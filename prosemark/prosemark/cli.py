from __future__ import annotations

import argparse
import json
import os
import sys
from pathlib import Path

from . import parse
from .core import batches, check, load_rules, merge, unreviewed
from .render import FORMATS
from .review import ReviewError, client, prompt, review

SUFFIXES = {".md": "markdown", ".markdown": "markdown", ".txt": "plain"}


def read(path: str) -> str:
    # Keep line endings as they are. Otherwise the offsets would be wrong.
    with open(path, encoding="utf-8", newline="") as f:
        return f.read()


def load(path: str) -> dict:
    data = json.loads(Path(path).read_text(encoding="utf-8"))
    if not isinstance(data, dict):
        raise ValueError(f"{path} does not contain a JSON object.")
    return data


def say(text: str) -> None:
    print(text, file=sys.stderr)


def arguments() -> argparse.ArgumentParser:
    common = argparse.ArgumentParser(add_help=False)
    common.add_argument("--rules", help="a rules file to use instead of the built-in one")
    output = argparse.ArgumentParser(add_help=False)
    output.add_argument("--format", choices=FORMATS, default="text")
    output.add_argument("-o", "--output", help="write to this file instead of the terminal")
    parser = argparse.ArgumentParser(add_help=False)
    parser.add_argument("--parser", default=parse.MODEL, help="spaCy model")

    ap = argparse.ArgumentParser(prog="prosemark", description="Annotate patterns in a text. The text is never edited.")
    sub = ap.add_subparsers(dest="command", required=True)
    c = sub.add_parser("check", parents=[common, output, parser], help="annotate a file with the parser only")
    c.add_argument("file")
    c.add_argument("--candidates", action="store_true", help="add less certain matches for a reviewer")
    r = sub.add_parser("review", parents=[common, output, parser], help="annotate a file with the parser and a model")
    r.add_argument("file")
    r.add_argument("--model", default=os.environ.get("PROSEMARK_MODEL"), help="default: $PROSEMARK_MODEL")
    r.add_argument("--base-url", default=os.environ.get("PROSEMARK_BASE_URL"),
                   help="OpenAI-compatible endpoint, default: $PROSEMARK_BASE_URL")
    b = sub.add_parser("batch", parents=[common], help="print the review task for one part of the text")
    b.add_argument("file")
    b.add_argument("report")
    b.add_argument("number", type=int)
    m = sub.add_parser("merge", parents=[common, output], help="combine a JSON report with its reviews")
    m.add_argument("file")
    m.add_argument("report")
    m.add_argument("reviews", nargs="+")
    m.add_argument("--partial", action="store_true", help="accept an incomplete review")
    sub.add_parser("rules", parents=[common], help="print the active rules as JSON")
    return ap


def run(args) -> int:
    rules = load_rules(args.rules)
    if args.command == "rules":
        print(json.dumps(rules, indent=2, ensure_ascii=False))
        return 0
    path = Path(args.file)
    if path.suffix.lower() not in SUFFIXES:
        raise ValueError(f"Only {', '.join(SUFFIXES)} files are supported.")
    fmt, source, status = SUFFIXES[path.suffix.lower()], read(args.file), 0
    if args.command == "batch":
        parts = batches(source, load(args.report))
        if not 1 <= args.number <= len(parts):
            raise ValueError(f"There are {len(parts)} batches.")
        print(prompt(parts[args.number - 1], rules, len(parts)))
        return 0
    if args.output and Path(args.output).resolve() == path.resolve():
        raise ValueError("The output would overwrite the source file.")

    if args.command == "check":
        report = check(source, fmt, rules, parse.load(args.parser), args.candidates)
    else:
        if args.command == "review":
            if not args.model or not args.base_url:
                raise ValueError("Set --model and --base-url, or PROSEMARK_MODEL and PROSEMARK_BASE_URL.")
            ask = client(args.base_url, args.model, os.environ.get("PROSEMARK_API_KEY"))
            report = check(source, fmt, rules, parse.load(args.parser), candidates=True)
            reviews = review(source, report, rules, ask, say)
        else:
            report, reviews = load(args.report), [load(p) for p in args.reviews]
        ids, parts = unreviewed(report, reviews)
        if ids or parts:
            if ids:
                say(f"No valid verdict for: {', '.join(ids)}")
            if parts:
                say(f"No review for batch: {', '.join(map(str, parts))}")
            if args.command == "merge" and not args.partial:
                raise ValueError("The review is not complete. Finish it, or use --partial.")
            status = 1  # the result is written, but it is incomplete
        report, problems = merge(source, report, reviews, rules)
        report["complete"] = not status
        for p in problems:
            say(f"Ignored: {p}")

    text = FORMATS[args.format](source, report, rules, path.name)
    if args.output:
        Path(args.output).write_text(text + "\n", encoding="utf-8")
    else:
        print(text)
    return status


def main(argv: list[str] | None = None) -> int:
    try:
        return run(arguments().parse_args(argv))
    except (ValueError, OSError, parse.ParserMissing, ReviewError) as e:
        say(f"prosemark: {e}")
        return 2
