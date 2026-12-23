import json
import logging
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

import jwt
import pytest
from cryptography.hazmat.primitives.asymmetric import rsa

pytest.importorskip("fastapi")
pytest.importorskip("azure.ai.projects")
from azure.core.credentials import AccessToken
from fastapi.testclient import TestClient

from parses import RAW, FakeNlp
from prosemark import api, foundry, parse
from prosemark.review import ReviewError
from test_prosemark import answer_all

TEXT = RAW["result-connective"][1]
KEY = {"X-API-Key": "k"}


@pytest.fixture
def start(monkeypatch):
    opened = []

    def _start(ask=None, entra=False):
        for name in ("PROSEMARK_SERVICE_KEY", "ENTRA_TENANT_ID", "ENTRA_CLIENT_ID"):
            monkeypatch.delenv(name, raising=False)
        if entra:
            monkeypatch.setenv("ENTRA_TENANT_ID", "tenant")
            monkeypatch.setenv("ENTRA_CLIENT_ID", "client")
        else:
            monkeypatch.setenv("PROSEMARK_SERVICE_KEY", "k")
        monkeypatch.setattr(parse, "load", lambda: FakeNlp())
        monkeypatch.setattr(api, "model_from_environment", lambda: ask)
        c = TestClient(api.app)
        c.__enter__()
        opened.append(c)
        return c

    yield _start
    for c in opened:
        c.__exit__(None, None, None)


def finish(c, **body):
    r = c.post("/jobs", json=body, headers=KEY)
    assert r.status_code == 202, r.text
    for _ in range(200):
        job = c.get(f"/jobs/{r.json()['id']}", headers=KEY).json()
        if job["status"] in {"done", "failed"}:
            return job
        time.sleep(0.01)
    raise AssertionError("the job did not finish")


def test_key_is_required(start, monkeypatch):
    c = start()
    assert c.get("/health").status_code == 200
    assert c.post("/jobs", json={"text": TEXT}).status_code == 401
    assert c.get("/jobs/x", headers={"X-API-Key": "wrong"}).status_code == 401
    assert c.get("/jobs/x", headers=KEY).status_code == 404
    monkeypatch.delenv("PROSEMARK_SERVICE_KEY")
    with pytest.raises(RuntimeError), TestClient(api.app):
        pass


def test_parser_only_never_calls_the_model(start):
    c = start(lambda text: pytest.fail("the model was called"))
    job = finish(c, text=TEXT, format="plain", review=False)
    assert [a["quote"] for a in job["result"]["annotations"]] == [", so"]


def test_review_job(start):
    job = finish(start(answer_all), text=TEXT, format="plain")
    assert job["status"] == "done" and job["result"]["complete"]
    assert [a["confidence"] for a in job["result"]["annotations"]] == ["high"]
    assert not finish(start(lambda text: "Sorry."), text=TEXT, format="plain")["result"]["complete"]


def test_refusals(start, monkeypatch):
    c = start()
    assert c.post("/jobs", json={"text": TEXT}, headers=KEY).status_code == 503
    monkeypatch.setattr(api, "MAX_CHARS", 10)
    assert c.post("/jobs", json={"text": TEXT, "review": False}, headers=KEY).status_code == 413
    monkeypatch.setattr(api, "MAX_CHARS", 1000)
    monkeypatch.setattr(api, "MAX_PARAGRAPH", 10)
    assert "paragraph" in finish(c, text=TEXT, review=False)["error"]
    monkeypatch.setattr(api, "MAX_JOBS", 1)
    assert c.post("/jobs", json={"text": TEXT, "review": False}, headers=KEY).status_code == 429
    monkeypatch.setattr(api, "KEEP_SECONDS", -1)
    assert finish_or_gone(c) == 404


def finish_or_gone(c):
    job_id = c.post("/jobs", json={"text": "x", "review": False}, headers=KEY).json()["id"]
    for _ in range(200):
        code = c.get(f"/jobs/{job_id}", headers=KEY).status_code
        if code == 404:
            return code
        time.sleep(0.01)


def test_log_has_only_length_status_and_duration(start, caplog):
    def crash(text):
        raise KeyError(text)

    c = start(crash)
    log = logging.getLogger("prosemark.api")
    log.addHandler(caplog.handler)
    try:
        job = finish(c, text=TEXT, format="plain")
        time.sleep(0.05)
    finally:
        log.removeHandler(caplog.handler)
    assert job["status"] == "failed" and job["error"] == "Internal error (KeyError)."
    [record] = caplog.records
    assert record.getMessage().startswith(f"length={len(TEXT)} status=failed seconds=")


@pytest.fixture
def fake_foundry(monkeypatch):
    """Use the real SDK, with a fake sign-in and a local server."""
    class Credential:
        def get_token(self, *scopes, **kwargs):
            return AccessToken("token", int(time.time()) + 3600)

    seen, reply = [], {}

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            seen.append((self.path, self.headers["Authorization"], body["model"]))
            data = json.dumps(reply["body"]).encode()
            self.send_response(reply["status"])
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def log_message(self, *args):
            pass

    monkeypatch.setattr(foundry, "DefaultAzureCredential", Credential)
    monkeypatch.setenv("no_proxy", "127.0.0.1")
    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    endpoint = f"http://127.0.0.1:{server.server_port}/api/projects/p"
    yield foundry.client(endpoint, "my-deployment"), reply, seen
    server.shutdown()
    server.server_close()


def test_foundry_request(fake_foundry):
    ask, reply, seen = fake_foundry
    reply.update(status=200, body={
        "id": "1", "object": "chat.completion", "created": 1, "model": "m",
        "choices": [{"index": 0, "finish_reason": "stop", "message": {"role": "assistant", "content": "hi"}}]})
    assert ask("text") == "hi"
    assert seen == [("/api/projects/p/openai/v1/chat/completions", "Bearer token", "my-deployment")]


def test_foundry_errors_do_not_quote_the_response(fake_foundry):
    ask, reply, _ = fake_foundry
    reply.update(status=400, body={"error": {"code": "content_filter", "message": "secret text"}})
    with pytest.raises(ReviewError, match=r"^Foundry returned 400 \(content_filter\)\.$"):
        ask("text")


SIGNING_KEY, OTHER_KEY = (rsa.generate_private_key(public_exponent=65537, key_size=2048) for _ in range(2))


def token(key=SIGNING_KEY, kid="1", algorithm="RS256", **changes):
    claims = {
        "aud": "client", "iss": "https://login.microsoftonline.com/tenant/v2.0", "oid": "anna",
        "exp": int(time.time()) + 600, "roles": ["Prosemark.User"], **changes,
    }
    claims = {k: v for k, v in claims.items() if v is not None}
    return {"Authorization": "Bearer " + jwt.encode(claims, key, algorithm=algorithm, headers={"kid": kid})}


@pytest.fixture
def entra_keys(monkeypatch):
    public = json.loads(jwt.algorithms.RSAAlgorithm.to_jwk(SIGNING_KEY.public_key()))
    keys = {"keys": [{**public, "kid": "1", "use": "sig"}]}
    monkeypatch.setattr(jwt.PyJWKClient, "fetch_data", lambda self: keys)


@pytest.mark.parametrize("headers,status", [
    ({}, 401),
    (KEY, 401),
    ({"Authorization": "Bearer nonsense"}, 401),
    ({"X-MS-CLIENT-PRINCIPAL-ID": "anna"}, 401),
    (token(key=OTHER_KEY), 401),
    (token(kid="2"), 401),
    (token(key="x" * 32, algorithm="HS256"), 401),
    (token(key=None, algorithm="none"), 401),
    (token(exp=int(time.time()) - 600), 401),
    (token(exp=None), 401),
    (token(aud="another-api"), 401),
    (token(iss="https://login.microsoftonline.com/another/v2.0"), 401),
    (token(oid=None), 401),
    (token(roles=None), 403),
    (token(roles=["Another.Role"]), 403),
    (token(), 404),
])
def test_entra_tokens(start, entra_keys, headers, status):
    assert start(entra=True).get("/jobs/x", headers=headers).status_code == status


def test_callers_can_only_read_their_own_jobs(start, entra_keys):
    c = start(entra=True)
    r = c.post("/jobs", json={"text": "x", "review": False}, headers=token())
    path = f"/jobs/{r.json()['id']}"
    assert c.get(path, headers=token()).status_code == 200
    assert c.get(path, headers=token(oid="bo")).status_code == 404


def test_signing_keys_unavailable(start, monkeypatch):
    def fail(self):
        raise jwt.PyJWKClientConnectionError("down")

    monkeypatch.setattr(jwt.PyJWKClient, "fetch_data", fail)
    assert start(entra=True).get("/jobs/x", headers=token()).status_code == 503


@pytest.mark.parametrize("values", [
    {}, {"ENTRA_TENANT_ID": "t"}, {"PROSEMARK_SERVICE_KEY": "k", "ENTRA_CLIENT_ID": "c"},
    {"PROSEMARK_SERVICE_KEY": "k", "ENTRA_TENANT_ID": "t", "ENTRA_CLIENT_ID": "c"},
])
def test_exactly_one_kind_of_sign_in(monkeypatch, values):
    for name in ("PROSEMARK_SERVICE_KEY", "ENTRA_TENANT_ID", "ENTRA_CLIENT_ID"):
        monkeypatch.setenv(name, values.get(name, ""))
    with pytest.raises(RuntimeError):
        api.auth.from_environment()
