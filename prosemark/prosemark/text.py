"""Turn a file into prose segments whose characters map back to the original."""
from __future__ import annotations

import re
from dataclasses import dataclass, field

from markdown_it import MarkdownIt

URL = re.compile(r"(?:https?://|www\.)[^\s<>)\]]*[^\s<>)\].,;:!?'\"]")
TAG = re.compile(r"<!--.*?-->|</?[a-zA-Z][^>]*>", re.S)
AUTOLINK = re.compile(r"<(?:[a-zA-Z][a-zA-Z0-9+.-]*:[^\s>]*|[^\s@>]+@[^\s>]+)>")
FRONT_MATTER = re.compile(r"\A---[ \t]*\r?\n.*?\r?\n---[ \t]*(?=\r?\n|\Z)", re.S)


@dataclass
class Segment:
    """Clean text, plus the original (start, end) of each clean character."""

    text: str = ""
    spans: list[tuple[int, int]] = field(default_factory=list)

    def add(self, char: str, start: int, end: int) -> None:
        if char.isspace():
            if not self.text or self.text[-1] == " ":
                return
            char = " "
        self.text += char
        self.spans.append((start, end))

    def original(self, start: int, end: int) -> tuple[int, int]:
        return self.spans[start][0], self.spans[end - 1][1]


def _lines(source: str) -> list[tuple[int, str]]:
    out, pos = [], 0
    for line in source.split("\n"):
        out.append((pos, line))
        pos += len(line) + 1
    return out


def _link_targets(chars: str) -> dict[int, int]:
    """Map positions of link punctuation to the position after it."""
    skip: dict[int, int] = {}
    stack: list[int] = []
    i = 0
    while i < len(chars):
        c = chars[i]
        if c == "\\":
            i += 2
            continue
        if c == "[":
            stack.append(i)
        elif c == "]" and stack:
            opening = stack.pop()
            end = None
            if chars[i + 1 : i + 2] == "(":
                depth = 0
                for j in range(i + 1, len(chars)):
                    depth += (chars[j] == "(") - (chars[j] == ")")
                    if depth == 0:
                        end = j + 1
                        break
            elif chars[i + 1 : i + 2] == "[":
                close = chars.find("]", i + 2)
                end = close + 1 if close != -1 else None
            if end is not None:
                if opening and chars[opening - 1] == "!":
                    skip[opening - 1] = end  # drop the whole image
                else:
                    skip[opening] = opening + 1
                    skip[i] = end
                i = end
                continue
        i += 1
    return skip


def _inline(chars: str, positions: list[int]) -> Segment:
    """Remove inline Markdown. Code and URLs become one placeholder letter."""
    seg = Segment()
    skip = _link_targets(chars)
    i, n = 0, len(chars)

    def placeholder(end: int) -> None:
        seg.add("X", positions[i], positions[end - 1] + 1)

    while i < n:
        c = chars[i]
        if i in skip:
            i = skip[i]
            continue
        if c == "\\" and i + 1 < n and not chars[i + 1].isalnum() and not chars[i + 1].isspace():
            seg.add(chars[i + 1], positions[i], positions[i + 1] + 1)
            i += 2
            continue
        if c == "`":
            ticks = re.match(r"`+", chars[i:]).group()
            close = re.search(rf"(?<!`){ticks}(?!`)", chars[i + len(ticks) :])
            if close:
                end = i + len(ticks) + close.end()
                placeholder(end)
                i = end
                continue
        if c == "<":
            link = AUTOLINK.match(chars, i)
            if link:
                placeholder(link.end())
                i = link.end()
                continue
            tag = TAG.match(chars, i)
            if tag:
                i = tag.end()
                continue
        url = URL.match(chars, i) if c in "hw" else None
        if url:
            placeholder(url.end())
            i = url.end()
            continue
        if c in "*_~":
            run = re.match(re.escape(c) + "+", chars[i:]).group()
            end = i + len(run)
            before = chars[i - 1] if i else " "
            after = chars[end] if end < n else " "
            spaced = before.isspace() and after.isspace()
            in_word = before.isalnum() and after.isalnum()
            markup = not spaced and not (c == "_" and in_word) and not (c == "~" and len(run) != 2)
            if markup:
                i = end
                continue
        seg.add(c, positions[i], positions[i] + 1)
        i += 1
    return seg


def _markdown(source: str) -> list[Segment]:
    front = FRONT_MATTER.match(source)
    parsed = source
    if front:  # blank it out, keeping every line break
        parsed = re.sub(r"[^\n]", " ", front.group()) + source[front.end() :]
    lines = _lines(source)
    out, skipping = [], 0
    for token in MarkdownIt("commonmark").enable("table").parse(parsed):
        if token.type in ("table_open", "heading_open"):
            skipping += 1
        elif token.type in ("table_close", "heading_close"):
            skipping -= 1
        elif token.type == "inline" and not skipping and token.map:
            chars, positions = "", []
            block = lines[token.map[0] : token.map[1]]
            for (start, line), content in zip(block, token.content.split("\n")):
                col = line.rfind(content.rstrip())
                if col < 0:
                    continue
                if chars:
                    chars += " "
                    positions.append(positions[-1] + 1)
                content = content.rstrip()
                chars += content
                positions += range(start + col, start + col + len(content))
            out.append(_inline(chars, positions))
    return out


def _plain(source: str) -> list[Segment]:
    out = []
    for block in re.finditer(r"\S(?:.|\n(?![ \t\r]*(?:\n|\Z)))*", source):
        seg = Segment()
        for i, c in enumerate(block.group(), block.start()):
            seg.add(c, i, i + 1)
        out.append(seg)
    return out


def segments(source: str, fmt: str) -> list[Segment]:
    found = _markdown(source) if fmt == "markdown" else _plain(source)
    return [s for s in found if s.text.strip()]
