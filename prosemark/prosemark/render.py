from __future__ import annotations

import json
from html import escape

CSS = """
:root{color-scheme:light dark;--bg:#FFFCF1;--fg:#122338;--head:#004267;--mark:#F8E9C3;--line:#0069B4;--muted:#4b6479}
@media(prefers-color-scheme:dark){:root{--bg:#122338;--fg:#FFFCF1;--head:#F8E9C3;--mark:#004267;--line:#F8E9C3;--muted:#C9D6E2}}
body{margin:0 auto;max-width:46rem;padding:2rem 1.25rem;background:var(--bg);color:var(--fg);font:1rem/1.6 system-ui,sans-serif}
h1,h2{color:var(--head);line-height:1.25}h1{font-size:1.5rem}h2{font-size:1.15rem;margin-top:2.5rem}
.text{white-space:pre-wrap;overflow-wrap:anywhere}
mark{background:var(--mark);color:inherit;border-bottom:2px solid var(--line)}
mark.medium{border-bottom-style:dashed}mark.low{border-bottom-style:dotted}
a{color:inherit}sup a{font-weight:600;text-decoration:none;padding:0 .15em}
li{margin:0 0 1.25rem;overflow-wrap:anywhere}.muted{color:var(--muted);font-size:.9rem}
"""


def as_json(source: str, report: dict, rules: list[dict], name: str) -> str:
    return json.dumps(report, indent=2, ensure_ascii=False)


def as_text(source: str, report: dict, rules: list[dict], name: str) -> str:
    names = {r["id"]: r for r in rules}
    out = []
    for a in report["annotations"]:
        quote = " ".join(a["quote"].split())
        out.append(f"{name}:{a['line']}:{a['column']}  {a['rule']}  [{a['confidence']}]")
        out.append(f"    {quote}")
        out.append(f"    {a['reason']}")
    out.append("")
    for rule, s in report["summary"].items():
        out.append(f"{names[rule]['name']}: {s['count']} ({s['per_1000_words']} per 1,000 words)")
    out.append(f"{len(report['annotations'])} annotations in {report['words']} words.")
    if report.get("rejected"):
        out.append(f"{len(report['rejected'])} candidates were rejected by the reviewer.")
    return "\n".join(out).lstrip("\n")


def as_html(source: str, report: dict, rules: list[dict], name: str) -> str:
    names, items = {r["id"]: r for r in rules}, report["annotations"]
    edges = sorted({0, len(source), *(a["start"] for a in items), *(a["end"] for a in items)})
    rank = {"low": 0, "medium": 1, "high": 2}
    body = []
    for left, right in zip(edges, edges[1:]):
        piece = escape(source[left:right])
        inside = [a for a in items if a["start"] <= left and right <= a["end"]]
        if inside:
            level = max((a["confidence"] for a in inside), key=rank.get)
            title = escape("; ".join(names[a["rule"]]["name"] for a in inside), quote=True)
            piece = f'<mark class="{level}" title="{title}">{piece}</mark>'
        body.append(piece)
        for n, a in enumerate(items, 1):
            if a["end"] == right:
                body.append(f'<sup><a href="#n{n}">{n}</a></sup>')
    notes = []
    for n, a in enumerate(items, 1):
        r = names[a["rule"]]
        notes.append(
            f'<li id="n{n}"><strong>{escape(r["name"])}</strong> '
            f'<span class="muted">line {a["line"]}, {a["confidence"]} confidence</span><br>'
            f'“{escape(a["quote"])}”<br>{escape(a["reason"])}</li>'
        )
    used = [r for r in rules if r["id"] in report["summary"]]
    legend = []
    for r in used:
        cites = "<br>".join(
            f'<a href="{escape(c["url"], quote=True)}">{escape(c["cite"])}</a>' if c.get("url") else escape(c["cite"])
            for c in r["sources"]
        )
        s = report["summary"][r["id"]]
        legend.append(
            f'<li><strong>{escape(r["name"])}</strong> '
            f'<span class="muted">{s["count"]} found, {s["per_1000_words"]} per 1,000 words</span><br>'
            f'{escape(r["definition"])}<br>Avoid: {escape(r["avoid"])}<br>Prefer: {escape(r["prefer"])}'
            f'<br><span class="muted">{cites}</span></li>'
        )
    rejected = len(report.get("rejected", []))
    note = f'<p class="muted">{rejected} candidates were rejected by the reviewer.</p>' if rejected else ""
    return (
        '<!doctype html><html lang="en"><meta charset="utf-8">'
        '<meta name="viewport" content="width=device-width,initial-scale=1">'
        f"<title>{escape(name)}</title><style>{CSS}</style><h1>{escape(name)}</h1>"
        '<p class="muted">Underline: solid is high confidence, dashed is medium, dotted is low.</p>'
        f'<div class="text">{"".join(body)}</div>'
        f'<h2>Annotations</h2><ol>{"".join(notes)}</ol>{note}<h2>Rules</h2><ul>{"".join(legend)}</ul></html>'
    )


FORMATS = {"text": as_text, "json": as_json, "html": as_html}
