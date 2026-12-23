"""Create annotations, and merge them with the verdicts of a reviewer."""
from __future__ import annotations

import hashlib
import re
from bisect import bisect_right
from pathlib import Path

import yaml

from .detect import DETECTORS, explain
from .parse import sentences
from .text import segments

RULES = Path(__file__).with_name("rules.yaml")
# Confidence for each verdict: found with the strict settings, found with the looser ones.
CONFIDENCE = {"agree": ("high", "medium"), "unsure": ("medium", "low"), "reject": ("low", "low")}
BATCH_WORDS = 800
BATCH_CANDIDATES = 25


def load_rules(path: str | Path | None = None) -> list[dict]:
    data = yaml.safe_load(Path(path or RULES).read_text(encoding="utf-8"))
    rules = data["rules"]
    for r in rules:
        missing = {"id", "name", "definition", "avoid", "prefer", "sources"} - r.keys()
        if missing:
            raise ValueError(f"Rule {r.get('id', '?')} lacks: {', '.join(sorted(missing))}")
    return [r for r in rules if r.get("enabled", True)]


def digest(source: str) -> str:
    return hashlib.sha256(source.encode("utf-8")).hexdigest()


def annotation(source: str, rule: str, start: int, end: int, reason: str, **extra) -> dict:
    breaks = [m.start() for m in re.finditer("\n", source)]
    row = bisect_right(breaks, start - 1)
    column = start - (breaks[row - 1] + 1 if row else 0)
    return {
        "id": hashlib.sha256(f"{rule}:{start}:{end}".encode()).hexdigest()[:8],
        "rule": rule,
        "start": start,
        "end": end,
        "line": row + 1,
        "column": column + 1,
        "quote": source[start:end],
        "reason": reason,
        **extra,
    }


def summarize(report: dict) -> dict:
    counts: dict[str, int] = {}
    for a in report["annotations"]:
        counts[a["rule"]] = counts.get(a["rule"], 0) + 1
    words = report["words"]
    report["summary"] = {
        r: {"count": c, "per_1000_words": round(1000 * c / words, 1) if words else 0}
        for r, c in sorted(counts.items())
    }
    return report


def overlap(a: dict, b: dict) -> bool:
    return a["rule"] == b["rule"] and a["start"] < b["end"] and b["start"] < a["end"]


def check(source: str, fmt: str, rules: list[dict], nlp, candidates: bool = False) -> dict:
    """Find matches. With candidates=True, add the results of the looser settings."""
    strict, loose, words = {}, {}, 0
    for seg in segments(source, fmt):
        words += len(re.findall(r"\w[\w'’-]*", seg.text))
        for sent in sentences(nlp(seg.text)):
            for rule in rules:
                detector = DETECTORS.get(rule["id"])
                if not detector:
                    continue  # no parser support: the reviewer can still use it
                options = rule.get("options") or {}
                passes = [(strict, options, "medium")]
                if candidates:
                    passes.append((loose, {**options, **(rule.get("candidate_options") or {})}, "low"))
                for found, opts, confidence in passes:
                    for span in detector(sent, opts):
                        start, end = seg.original(sent[span[0]].start, sent[span[1]].end)
                        a = annotation(
                            source, rule["id"], start, end, explain(rule["id"], sent, span),
                            sentence=seg.text[sent[0].start : sent[-1].end],
                            found_by="parser", strict=found is strict, review=None, confidence=confidence,
                        )
                        found[a["id"]] = a
    extra = [a for a in loose.values() if not any(overlap(a, b) for b in strict.values())]
    report = {
        "sha256": digest(source), "format": fmt, "offsets": "unicode code points",
        "words": words, "candidates": candidates,
        "annotations": sorted([*strict.values(), *extra], key=lambda a: (a["start"], a["end"])),
    }
    if candidates:
        report["batches"] = len(batches(source, report))
    return summarize(report)


def batches(source: str, report: dict) -> list[dict]:
    """Split the text into parts that a reviewer can handle. Every paragraph is in one part."""
    if report["sha256"] != digest(source):
        raise ValueError("The file has changed since the check. Run the check again.")
    out: list[dict] = []
    words = 0
    for seg in segments(source, report["format"]):
        start, end = seg.spans[0][0], seg.spans[-1][1]
        items = [a for a in report["annotations"] if start <= a["start"] < end and a["found_by"] == "parser"]
        size = len(seg.text.split())
        full = out and (
            words + size > BATCH_WORDS or len(out[-1]["candidates"]) + len(items) > BATCH_CANDIDATES
        )
        if not out or full:
            out.append({"batch": len(out) + 1, "paragraphs": [], "candidates": []})
            words = 0
        words += size
        out[-1]["paragraphs"].append(
            {"line": source.count("\n", 0, start) + 1, "start": start, "end": end, "text": source[start:end]}
        )
        out[-1]["candidates"] += items
    return out


def as_list(review: dict, key: str) -> list:
    value = review.get(key)
    return value if isinstance(value, list) else []


def unreviewed(report: dict, reviews: list[dict]) -> tuple[list[str], list[int]]:
    """Return the ids without a valid verdict and the batches without a review."""
    done = {
        str(v.get("id")) for r in reviews for v in as_list(r, "verdicts")
        if isinstance(v, dict) and str(v.get("verdict")) in CONFIDENCE
    }
    seen = {str(r.get("batch")) for r in reviews}
    ids = [a["id"] for a in report["annotations"] if a["found_by"] == "parser" and a["id"] not in done]
    return ids, [n for n in range(1, report.get("batches", 0) + 1) if str(n) not in seen]


def merge(source: str, report: dict, reviews: list[dict], rules: list[dict]) -> tuple[dict, list[str]]:
    """Apply reviews. Returns the new report and a list of refused entries."""
    parts = {str(b["batch"]): b["paragraphs"] for b in batches(source, report)}
    everything = [p for part in parts.values() for p in part]
    known, problems = {a["id"]: dict(a) for a in report["annotations"]}, []
    for review in reviews:
        for v in as_list(review, "verdicts"):
            target = known.get(str(v.get("id"))) if isinstance(v, dict) else None
            verdict = str(v.get("verdict")) if target else None
            if target is None or verdict not in CONFIDENCE:
                problems.append(f"Unknown id or verdict: {v}")
                continue
            target.update(review=verdict, confidence=CONFIDENCE[verdict][0 if target["strict"] else 1])
            if v.get("reason"):
                target["reason"] = str(v["reason"])

    ids = {r["id"] for r in rules}
    for review in reviews:
        # A review of one batch can only add matches from that batch.
        paragraphs = parts.get(str(review.get("batch")), everything)
        for x in as_list(review, "additions"):
            rule, quote = (x.get("rule"), x.get("quote")) if isinstance(x, dict) else (None, None)
            if not isinstance(rule, str) or rule not in ids or not isinstance(quote, str) or not quote.strip():
                problems.append(f"Unknown rule or empty quote: {x}")
                continue
            hits = [
                (p["start"] + m.start(), p["line"])
                for p in paragraphs for m in re.finditer(re.escape(quote), p["text"])
            ]
            if len(hits) > 1 and x.get("line"):
                # Either the line of the paragraph or the line of the quote itself.
                hits = [
                    (h, line) for h, line in hits
                    if str(x["line"]) in {str(line), str(source.count("\n", 0, h) + 1)}
                ]
            if len(hits) != 1:
                problems.append(f"Quote found {len(hits)} times, expected once: {quote!r}")
                continue
            start = hits[0][0]
            new = annotation(
                source, rule, start, start + len(quote), str(x.get("reason") or "Found by the reviewer only."),
                found_by="reviewer", strict=False, review="agree", confidence="low",
            )
            if any(overlap(a, new) for a in known.values()):
                problems.append(f"Already annotated for {rule}: {quote!r}")
            else:
                known[new["id"]] = new
    ordered = sorted(known.values(), key=lambda a: (a["start"], a["end"]))
    return summarize({
        **report,
        "annotations": [a for a in ordered if a["review"] != "reject"],
        "rejected": [a for a in ordered if a["review"] == "reject"],
    }), problems
