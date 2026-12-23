"""HTTP API. Jobs are kept in the memory of one process, so run exactly one."""
from __future__ import annotations

import hmac
import logging
import os
import threading
import time
import uuid
from concurrent.futures import ThreadPoolExecutor
from contextlib import asynccontextmanager
from dataclasses import dataclass, field
from typing import Any, Callable, Literal

from fastapi import FastAPI, HTTPException, Request, Security
from fastapi.responses import JSONResponse
from fastapi.security import APIKeyHeader
from pydantic import BaseModel

from . import parse
from .core import check, load_rules, merge, unreviewed
from .review import ReviewError, review
from .text import segments

MAX_CHARS = 500_000
MAX_PARAGRAPH = 50_000  # spaCy's memory use grows with the length of a paragraph
MAX_JOBS = 100
KEEP_SECONDS = 3600
WORKERS = 4
KEY_HEADER = "X-API-Key"
OPEN_PATHS = {"/health", "/docs", "/openapi.json"}

log = logging.getLogger("prosemark.api")


class JobRequest(BaseModel):
    text: str
    format: Literal["markdown", "plain"] = "markdown"
    review: bool = True  # False: parser only, and the text is not sent to a model


class JobView(BaseModel):
    id: str
    status: Literal["queued", "running", "done", "failed"]
    error: str | None = None
    result: dict[str, Any] | None = None


@dataclass
class Job:
    id: str = field(default_factory=lambda: uuid.uuid4().hex)
    status: str = "queued"
    error: str | None = None
    result: dict | None = None
    finished: float | None = None


class Service:
    def __init__(self, nlp, ask: Callable[[str], str] | None):
        self.nlp, self.ask, self.rules = nlp, ask, load_rules()
        self.jobs: dict[str, Job] = {}
        self.jobs_lock, self.nlp_lock = threading.Lock(), threading.Lock()
        self.pool = ThreadPoolExecutor(WORKERS)

    def forget_old(self) -> None:
        limit = time.monotonic() - KEEP_SECONDS
        self.jobs = {i: j for i, j in self.jobs.items() if j.finished is None or j.finished > limit}

    def get(self, job_id: str) -> Job | None:
        with self.jobs_lock:
            self.forget_old()
            return self.jobs.get(job_id)

    def submit(self, request: JobRequest) -> Job | None:
        with self.jobs_lock:
            self.forget_old()
            if len(self.jobs) >= MAX_JOBS:
                return None
            job = Job()
            self.jobs[job.id] = job
        self.pool.submit(self.run, job, request)
        return job

    def run(self, job: Job, request: JobRequest) -> None:
        began = time.monotonic()
        job.status = "running"
        try:
            job.result = self.annotate(request)
            status = "done"
        except ReviewError as e:
            job.error, status = str(e), "failed"
        except Exception as e:
            # The message of an unexpected error could quote the text, so only its type is kept.
            job.error, status = f"Internal error ({type(e).__name__}).", "failed"
        job.finished = time.monotonic()
        job.status = status  # last, so that a finished job always has its result
        # Nothing else about a job may be logged.
        log.info("length=%d status=%s seconds=%.1f", len(request.text), status, job.finished - began)

    def annotate(self, request: JobRequest) -> dict:
        text, fmt = request.text, request.format
        if any(len(s.text) > MAX_PARAGRAPH for s in segments(text, fmt)):
            raise ReviewError(f"A paragraph is longer than {MAX_PARAGRAPH} characters.")
        with self.nlp_lock:
            report = check(text, fmt, self.rules, self.nlp, candidates=request.review)
        if not request.review:
            return report
        reviews = review(text, report, self.rules, self.ask)
        complete = not any(unreviewed(report, reviews))
        report, problems = merge(text, report, reviews, self.rules)
        return {**report, "complete": complete, "ignored": problems}


def model_from_environment() -> Callable[[str], str] | None:
    endpoint, model = os.environ.get("FOUNDRY_PROJECT_ENDPOINT"), os.environ.get("FOUNDRY_MODEL_NAME")
    if not endpoint and not model:
        return None
    if not endpoint or not model:
        raise RuntimeError("Set both FOUNDRY_PROJECT_ENDPOINT and FOUNDRY_MODEL_NAME, or neither.")
    from .foundry import client

    return client(endpoint, model)


@asynccontextmanager
async def lifespan(app: FastAPI):
    key = os.environ.get("PROSEMARK_SERVICE_KEY")
    if not key:
        raise RuntimeError("Set PROSEMARK_SERVICE_KEY to the key that callers must send.")
    if not log.handlers:
        handler = logging.StreamHandler()
        handler.setFormatter(logging.Formatter("%(asctime)s %(message)s"))
        log.addHandler(handler)
        log.setLevel(logging.INFO)
        log.propagate = False
    app.state.key = key.encode()
    app.state.service = Service(parse.load(), model_from_environment())
    # The SDKs log their own warnings. A failed call is reported in the job instead.
    for name in ("azure", "openai"):
        logging.getLogger(name).setLevel(logging.CRITICAL)
    yield
    app.state.service.pool.shutdown(wait=False, cancel_futures=True)


app = FastAPI(
    title="prosemark", lifespan=lifespan, redoc_url=None,
    # This only adds the "Authorize" button to /docs. `require_key` does the check.
    dependencies=[Security(APIKeyHeader(name=KEY_HEADER, auto_error=False))],
)


@app.middleware("http")
async def require_key(request: Request, call_next):
    """Check the key before the body is read."""
    if request.url.path not in OPEN_PATHS:
        given = request.headers.get(KEY_HEADER, "").encode()
        if not hmac.compare_digest(given, request.app.state.key):
            return JSONResponse({"detail": f"Missing or wrong {KEY_HEADER}."}, 401)
    return await call_next(request)


@app.get("/health")
def health() -> dict:
    return {"status": "ok"}


@app.post("/jobs", status_code=202, response_model_exclude_none=True)
def create_job(body: JobRequest, request: Request) -> JobView:
    service: Service = request.app.state.service
    if len(body.text) > MAX_CHARS:
        raise HTTPException(413, f"The text is longer than {MAX_CHARS} characters.")
    if body.review and not service.ask:
        raise HTTPException(503, 'No model is configured. Send "review": false to use only the parser.')
    job = service.submit(body)
    if not job:
        raise HTTPException(429, "Too many jobs. Try again later.")
    return JobView(id=job.id, status="queued")


@app.get("/jobs/{job_id}", response_model_exclude_none=True)
def read_job(job_id: str, request: Request) -> JobView:
    job = request.app.state.service.get(job_id)
    if not job:
        raise HTTPException(404, "Unknown job. Jobs are deleted after an hour and when the service restarts.")
    return JobView(id=job.id, status=job.status, error=job.error, result=job.result)
