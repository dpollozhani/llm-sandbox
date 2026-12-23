import json
import re
import threading
from http.server import BaseHTTPRequestHandler, HTTPServer

import pytest

from parses import CLEAN, RAW, FakeNlp, words
from prosemark import cli, parse
from prosemark.core import batches, check, load_rules, merge, unreviewed
from prosemark.detect import DETECTORS, Token
from prosemark.review import review
from prosemark.text import segments

RULES = load_rules()


def run(text, fmt="plain"):
    return check(text, fmt, RULES, FakeNlp())


@pytest.mark.parametrize("rule", RAW)
def test_avoid_examples_match_their_own_rule_only(rule):
    text = RAW[rule][1]
    assert next(r for r in RULES if r["id"] == rule)["avoid"] == text
    assert [a["rule"] for a in run(text)["annotations"]] == [rule]


@pytest.mark.parametrize("text", [c[1] for c in CLEAN])
def test_prefer_examples_and_near_misses_are_clean(text):
    assert run(text)["annotations"] == []


def test_every_prefer_example_is_covered():
    clean = {c[1] for c in CLEAN}
    for r in RULES:
        for s in r["prefer"].replace(". ", ".|").split("|"):
            assert s in clean


@pytest.mark.parametrize("rule,quote", [
    ("noun-stacking", "Token expiry re-authentication failures"),
    ("nominalization", "performs a validation of"),
    ("reduced-clause", "Validated on load"),
    ("center-embedding", "if it is missing a key"),
    ("result-connective", ", so"),
])
def test_quotes(rule, quote):
    assert run(RAW[rule][1])["annotations"][0]["quote"] == quote


DOC = """---
title: x, so y
---
# Token expiry re-authentication failures

* **Validated** on [load](http://a.b/c_(d)), the
  config falls back to `defaults`.

```
A model often doesn't, so every point gets the same weight.
```

| a | b |
|---|---|
| c | d |

> See ![alt](i.png)<br> https://x.y/z, snake_case and *so* on.
"""


@pytest.mark.parametrize("newline", ["\n", "\r\n"])
def test_markdown_is_cleaned_and_maps_back(newline):
    src = DOC.replace("\n", newline)
    segs = segments(src, "markdown")
    assert [s.text for s in segs] == [
        "Validated on load, the config falls back to X.",
        "See X, snake_case and so on.",
    ]
    a = segs[0]
    i = a.text.index("Validated on load")
    start, end = a.original(i, i + len("Validated on load"))
    assert src[start:end] == "Validated** on [load"
    x = a.text.index("X")
    assert src[slice(*a.original(x, x + 1))] == "`defaults`"
    c = a.text.index("config")
    assert src[slice(*a.original(c, c + 6))] == "config"


def test_plain_paragraphs():
    assert [s.text for s in segments("One\ntwo.\n\n  \nThree.\n", "plain")] == ["One two.", "Three."]


def test_merge_confidence_and_validation():
    src = RAW["result-connective"][1] + " " + RAW["reduced-clause"][1]
    report = run(src)
    a, b = report["annotations"]
    out, problems = merge(src, report, [{
        "verdicts": [{"id": a["id"], "verdict": "agree"}, {"id": b["id"], "verdict": "reject"}, {"id": "nope", "verdict": "agree"}],
        "additions": [
            {"rule": "noun-stacking", "quote": "the same weight", "reason": "r"},
            {"rule": "noun-stacking", "quote": "not in the text"},
            {"rule": "noun-stacking", "quote": "the"},
            {"rule": "reduced-clause", "quote": "on load"},
            {"rule": "made-up", "quote": "config"},
        ],
    }], RULES)
    assert [(x["rule"], x["confidence"]) for x in out["annotations"]] == [
        ("result-connective", "high"), ("noun-stacking", "low")]
    assert [x["rule"] for x in out["rejected"]] == ["reduced-clause"]
    assert len(problems) == 5
    assert a["confidence"] == "medium"  # the input report is not changed
    with pytest.raises(ValueError):
        merge(src + " ", report, [], RULES)


def test_cli_end_to_end(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(parse, "load", lambda model: FakeNlp())
    f = tmp_path / "a.md"
    src = "Azure Data Factory runs it.\r\n\r\n- A model often **doesn't**, so every point gets the same weight.\r\n"
    f.write_bytes(src.encode())
    rep, rev, html = tmp_path / "r.json", tmp_path / "v.json", tmp_path / "a.html"
    assert cli.main(["check", str(f), "--format", "json", "-o", str(rep)]) == 0
    [a] = json.loads(rep.read_text())["annotations"]
    assert (a["line"], a["column"]) == (3, 28) and src[a["start"]:a["end"]] == ", so"
    rev.write_text(json.dumps({"verdicts": [{"id": a["id"], "verdict": "agree", "reason": "<b>"}]}))
    assert cli.main(["merge", str(f), str(rep), str(rev), "--format", "html", "-o", str(html)]) == 0
    page = html.read_text()
    assert 'class="high"' in page and "&lt;b&gt;" in page
    assert f.read_bytes() == src.encode()
    assert cli.main(["check", str(f), "-o", str(f)]) == 2
    assert cli.main(["check", str(tmp_path / "a.docx")]) == 2


def test_real_parser_on_the_house_examples():
    """Runs only where spaCy and its model are installed."""
    try:
        nlp = parse.load()
    except parse.ParserMissing as e:
        pytest.skip(str(e))
    missed = [r["id"] for r in RULES
              if r["id"] not in {a["rule"] for a in check(r["avoid"], "plain", RULES, nlp)["annotations"]}]
    assert not missed


# Candidates, batches and the review command.

STRICT = RAW["result-connective"][1]


def tok(raw):
    """Build a sentence for a detector from the notation in parses.py."""
    out, at = [], 0
    for word, tag, dep, head, lemma in words(raw):
        out.append(Token(word, lemma, tag, dep, head - 1, at, at + len(word)))
        at += len(word) + 1
    return out


@pytest.mark.parametrize("rule,raw,expected", [
    # The parser attached the first noun wrongly, but the tags show three nouns.
    ("noun-stacking", "Cache|NN|nsubj|4 entry|NN|compound|3 count|NN|dobj|4 grows|VBZ|ROOT|4", (0, 2)),
    ("nominalization", "They|PRP|nsubj|2 do|VBP|ROOT|2 enrichment|NN|dobj|2", (1, 2)),
    ("reduced-clause", "It|PRP|nsubj|2 stops|VBZ|ROOT|2 \u2014|:|punct|2 leaving|VBG|advcl|2 gaps|NNS|dobj|4", (3, 4)),
    ("center-embedding", "Jobs|NNS|nsubj|4 that|WDT|nsubj|3 fail|VBP|relcl|1 restart|VBP|ROOT|4", (1, 2)),
    ("result-connective", "It|PRP|nsubj|2 fails|VBZ|ROOT|2 ;|:|punct|2 so|RB|advmod|5 retry|VB|conj|2", (2, 3)),
])
def test_looser_settings_find_more(rule, raw, expected):
    r = next(r for r in RULES if r["id"] == rule)
    assert list(DETECTORS[rule](tok(raw), r["options"])) == []
    assert list(DETECTORS[rule](tok(raw), {**r["options"], **r["candidate_options"]})) == [expected]


@pytest.mark.parametrize("raw,strict", [
    ("Power|NNP|compound|3 BI|NNP|compound|3 client|NN|ROOT|3", False),
    ("Power|NNP|compound|4 BI|NNP|compound|4 REST|NN|compound|4 API|NN|ROOT|4", True),
])
def test_product_name_counts_as_one_noun(raw, strict):
    r = next(r for r in RULES if r["id"] == "noun-stacking")
    assert bool(list(DETECTORS["noun-stacking"](tok(raw), r["options"]))) is strict
    # The reviewer still sees both, because the parser's tags for names are not reliable.
    assert list(DETECTORS["noun-stacking"](tok(raw), {**r["options"], **r["candidate_options"]}))


def test_candidates_include_strict_matches_once():
    for _, text in RAW.values():
        strict = run(text)["annotations"]
        both = check(text, "plain", RULES, FakeNlp(), candidates=True)["annotations"]
        assert [a["id"] for a in both if a["strict"]] == [a["id"] for a in strict]


def long_report():
    src = "\n\n".join([STRICT] * 200)
    return src, check(src, "plain", RULES, FakeNlp(), candidates=True)


def test_batches_cover_everything_once():
    src, report = long_report()
    parts = batches(src, report)
    assert len(parts) == report["batches"] > 1
    assert sum(len(p["paragraphs"]) for p in parts) == 200
    assert [c["id"] for p in parts for c in p["candidates"]] == [a["id"] for a in report["annotations"]]
    assert all(len(p["candidates"]) <= 25 for p in parts)


def answer_all(text):
    ids = re.findall(r'"id": "([0-9a-f]{8})",\n  "rule"', text)
    return json.dumps({"verdicts": [{"id": i, "verdict": "agree"} for i in ids], "additions": []})


def test_review_asks_again_for_skipped_candidates():
    src, report = long_report()
    calls = []

    def forgetful(text):
        calls.append(text)
        data = json.loads(answer_all(text))
        if len(calls) == 1:
            data["verdicts"] = data["verdicts"][:3]
        return "Here it is:\n```json\n" + json.dumps(data) + "\n```"

    reviews = review(src, report, RULES, forgetful)
    assert len(calls) == report["batches"] + 1
    assert unreviewed(report, reviews) == ([], [])
    out, problems = merge(src, report, reviews, RULES)
    assert not problems and {a["confidence"] for a in out["annotations"]} == {"high"}


def test_review_survives_useless_answers():
    src, report = long_report()
    reviews = review(src, report, RULES, lambda text: "Sorry.")
    ids, parts = unreviewed(report, reviews)
    assert len(ids) == 200 and len(parts) == report["batches"]
    junk = {"batch": 1, "verdicts": ["x", {"id": ["a"], "verdict": []}], "additions": [None, {"rule": [], "quote": 3}]}
    out, problems = merge(src, report, [junk], RULES)
    assert len(problems) == 4 and len(out["annotations"]) == 200


def test_addition_is_limited_to_its_batch_and_line():
    src = "\n\n".join([STRICT] * 30)
    report = check(src, "plain", RULES, FakeNlp(), candidates=True)
    add = {"rule": "noun-stacking", "quote": "same weight"}
    _, problems = merge(src, report, [{"batch": 2, "additions": [add]}], RULES)
    assert "5 times" in problems[0]
    out, problems = merge(src, report, [{"batch": 2, "additions": [{**add, "line": "53"}]}], RULES)
    assert not problems
    assert [a["line"] for a in out["annotations"] if a["found_by"] == "reviewer"] == [53]


def test_merge_command_refuses_an_incomplete_review(tmp_path, monkeypatch, capsys):
    monkeypatch.setattr(parse, "load", lambda model: FakeNlp())
    f, rep, rev, out = (tmp_path / n for n in ("a.txt", "r.json", "v.json", "o.txt"))
    f.write_text(STRICT)
    assert cli.main(["check", str(f), "--candidates", "--format", "json", "-o", str(rep)]) == 0
    assert cli.main(["batch", str(f), str(rep), "1"]) == 0
    task = capsys.readouterr().out
    assert STRICT in task and "Batch 1 of 1" in task
    assert cli.main(["batch", str(f), str(rep), "2"]) == 2
    rev.write_text('{"verdicts": []}')
    merge_args = ["merge", str(f), str(rep), str(rev), "-o", str(out)]
    assert cli.main(merge_args) == 2 and not out.exists()
    assert "No review for batch: 1" in capsys.readouterr().err
    assert cli.main([*merge_args, "--partial"]) == 1 and out.exists()
    rev.write_text(json.dumps({"batch": 1, **json.loads(answer_all(task))}))
    assert cli.main(merge_args) == 0


def test_review_command_over_http(tmp_path, monkeypatch, capsys):
    seen = []

    class Handler(BaseHTTPRequestHandler):
        def do_POST(self):
            body = json.loads(self.rfile.read(int(self.headers["Content-Length"])))
            seen.append((self.path, self.headers["Authorization"], body["model"]))
            if len(seen) == 1:
                self.send_response(503)
                self.end_headers()
                return
            code = 401 if body["model"] == "locked" else 200
            data = {"choices": [{"message": {"content": answer_all(body["messages"][0]["content"])}}]}
            self.send_response(code)
            self.end_headers()
            self.wfile.write(json.dumps(data).encode())

        def log_message(self, *args):
            pass

    server = HTTPServer(("127.0.0.1", 0), Handler)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    monkeypatch.setenv("no_proxy", "127.0.0.1")
    monkeypatch.setattr("time.sleep", lambda s: None)
    monkeypatch.setattr(parse, "load", lambda model: FakeNlp())
    monkeypatch.setenv("PROSEMARK_API_KEY", "secret")
    f = tmp_path / "a.txt"
    f.write_text(STRICT)
    url = f"http://127.0.0.1:{server.server_port}/v1/"
    try:
        assert cli.main(["review", str(f), "--base-url", url, "--model", "m"]) == 0
        assert "[high]" in capsys.readouterr().out
        assert seen == [("/v1/chat/completions", "Bearer secret", "m")] * 2
        assert cli.main(["review", str(f), "--base-url", url, "--model", "locked"]) == 2
        assert "401" in capsys.readouterr().err
    finally:
        server.shutdown()
        server.server_close()
