import json
import logging
import threading
import time
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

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

    def _start(ask=None):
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
