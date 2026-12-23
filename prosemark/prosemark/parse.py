"""The only module that knows about spaCy."""
from __future__ import annotations

from typing import Iterator

from .detect import Sentence, Token

MODEL = "en_core_web_sm"


class ParserMissing(RuntimeError):
    pass


def load(model: str = MODEL):
    try:
        import spacy
    except ImportError as e:
        raise ParserMissing("spaCy is not installed. Run: pip install spacy") from e
    try:
        return spacy.load(model, disable=["ner"])
    except OSError as e:
        raise ParserMissing(f"Model not found. Run: python -m spacy download {model}") from e


def sentences(doc) -> Iterator[Sentence]:
    for sent in doc.sents:
        kept = [t for t in sent if not t.is_space]
        index = {t.i: n for n, t in enumerate(kept)}
        yield [
            Token(t.text, t.lemma_, t.tag_, t.dep_, index.get(t.head.i, n), t.idx, t.idx + len(t.text))
            for n, t in enumerate(kept)
        ]
