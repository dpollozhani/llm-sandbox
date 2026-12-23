"""Build the review prompt, and send it to a model when no agent is running the tool."""
from __future__ import annotations

import json
import time
import urllib.error
import urllib.request
from pathlib import Path
from typing import Callable

from .core import as_list, batches, unreviewed

INSTRUCTIONS = Path(__file__).with_name("instructions.md")
RULE_KEYS = ("id", "name", "definition", "question", "avoid", "prefer", "house_choice")
CANDIDATE_KEYS = ("id", "rule", "strict", "line", "quote", "sentence")
ATTEMPTS = 3


class ReviewError(RuntimeError):
    pass


def prompt(batch: dict, rules: list[dict], total: int) -> str:
    """The same text is used by the skill and by the review command."""
    show = lambda items, keys: json.dumps(
        [{k: i[k] for k in keys if k in i} for i in items], indent=1, ensure_ascii=False
    )
    text = "\n\n".join(f"[line {p['line']}]\n{p['text']}" for p in batch["paragraphs"])
    return (
        f"{INSTRUCTIONS.read_text(encoding='utf-8')}\n"
        f"# Rules\n{show(rules, RULE_KEYS)}\n\n"
        f"# Batch {batch['batch']} of {total}\n\n"
        f"## Paragraphs\n<paragraphs>\n{text}\n</paragraphs>\n\n"
        f"## Candidates\n{show(batch['candidates'], CANDIDATE_KEYS)}\n"
    )


def parse_answer(answer: str) -> dict:
    """Read the first JSON object. Models sometimes put text or a code fence around it."""
    start = answer.find("{")
    if start < 0:
        raise ValueError("no JSON object in the answer")
    data, _ = json.JSONDecoder().raw_decode(answer[start:])
    if not isinstance(data.get("verdicts"), list):
        raise ValueError('no "verdicts" list in the answer')
    return data


def client(base_url: str, model: str, key: str | None, timeout: float = 180) -> Callable[[str], str]:
    """Return a function that calls an OpenAI-compatible chat completions endpoint."""
    url = base_url.rstrip("/") + "/chat/completions"
    headers = {"Content-Type": "application/json"}
    if key:
        headers["Authorization"] = f"Bearer {key}"

    def ask(text: str) -> str:
        body = json.dumps({"model": model, "messages": [{"role": "user", "content": text}]}).encode()
        for attempt in range(ATTEMPTS):
            last = attempt == ATTEMPTS - 1
            try:
                with urllib.request.urlopen(urllib.request.Request(url, body, headers), timeout=timeout) as r:
                    data = json.load(r)
                return data["choices"][0]["message"]["content"] or ""
            except urllib.error.HTTPError as e:
                if last or (e.code != 429 and e.code < 500):
                    detail = e.read().decode("utf-8", "replace")[:300]
                    raise ReviewError(f"The model endpoint returned {e.code}: {detail}") from e
                wait = e.headers.get("Retry-After", "")
                time.sleep(min(int(wait), 60) if wait.isdigit() else 2**attempt)
            except (KeyError, IndexError, TypeError, ValueError) as e:
                raise ReviewError(f"The endpoint did not return a chat completion: {e!r}") from e
            except OSError as e:  # connection errors and timeouts
                if last:
                    raise ReviewError(f"Cannot reach {url}: {e}") from e
                time.sleep(2**attempt)
        raise AssertionError("unreachable")

    return ask


def review(source: str, report: dict, rules: list[dict], ask: Callable[[str], str], log=lambda text: None) -> list[dict]:
    """Review every batch. Candidates that the model skips are sent once more."""
    parts, reviews = batches(source, report), []
    for part in parts:
        log(f"Reviewing batch {part['batch']} of {len(parts)}")
        todo, got = part, None
        for _ in range(2):
            try:
                answer = parse_answer(ask(prompt(todo, rules, len(parts))))
            except ValueError as e:
                log(f"Batch {part['batch']}: unreadable answer ({e})")
                continue
            if got is None:
                # We know which batch this is. The model's own number is not trusted.
                got = {"batch": part["batch"], "verdicts": [], "additions": as_list(answer, "additions")}
            got["verdicts"] += answer["verdicts"]
            missing = set(unreviewed({"annotations": part["candidates"]}, [got])[0])
            if not missing:
                break
            todo = {**part, "candidates": [c for c in part["candidates"] if c["id"] in missing]}
        if got:
            reviews.append(got)
    return reviews
