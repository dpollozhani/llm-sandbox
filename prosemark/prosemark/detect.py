"""Pattern detectors. They work on parsed tokens and know nothing about files."""
from __future__ import annotations

import re
from dataclasses import dataclass
from typing import Callable, Iterator


@dataclass
class Token:
    text: str
    lemma: str
    tag: str  # Penn Treebank tag
    dep: str  # spaCy English dependency label
    head: int  # index in the sentence; the root points to itself
    start: int  # character offsets in the segment
    end: int


Sentence = list[Token]
Span = tuple[int, int]  # first and last token index, inclusive

SUBJECTS = {"nsubj", "nsubjpass", "csubj", "csubjpass"}
CLAUSES = {"relcl", "acl", "advcl", "parataxis"}
FINITE = {"VBD", "VBP", "VBZ", "MD"}
# Participles that work as prepositions.
PREPOSITION_LIKE = {
    "according", "assuming", "based", "compared", "concerning", "considering",
    "depending", "excluding", "following", "given", "including", "provided",
    "regarding", "starting",
}
# "so" followed by one of these is not a result connective.
NOT_RESULT = {"that", "as", "far", "much", "many", "called", "forth", "on", "long"}
LIGHT_VERBS = {
    "carry", "conduct", "do", "execute", "give", "have", "make", "perform",
    "provide", "take", "undertake",
}
NOMINALIZATIONS = {
    "acquisition": "acquire", "activation": "activate", "adjustment": "adjust",
    "aggregation": "aggregate", "allocation": "allocate", "analysis": "analyze",
    "application": "apply", "approval": "approve", "assessment": "assess",
    "assumption": "assume", "authentication": "authenticate",
    "authorization": "authorize", "calculation": "calculate",
    "cancellation": "cancel", "classification": "classify",
    "comparison": "compare", "completion": "complete",
    "computation": "compute", "configuration": "configure",
    "consideration": "consider", "consolidation": "consolidate",
    "conversion": "convert", "creation": "create", "decision": "decide",
    "deletion": "delete", "deployment": "deploy", "detection": "detect",
    "determination": "determine", "development": "develop",
    "discovery": "discover", "discussion": "discuss",
    "distribution": "distribute", "elimination": "eliminate",
    "enforcement": "enforce", "establishment": "establish",
    "estimation": "estimate", "evaluation": "evaluate",
    "examination": "examine", "execution": "execute", "expansion": "expand",
    "exploration": "explore", "extraction": "extract",
    "generation": "generate", "identification": "identify",
    "implementation": "implement", "improvement": "improve",
    "inspection": "inspect", "installation": "install",
    "integration": "integrate", "interpretation": "interpret",
    "introduction": "introduce", "investigation": "investigate",
    "maintenance": "maintain", "management": "manage",
    "measurement": "measure", "migration": "migrate",
    "modification": "modify", "normalization": "normalize",
    "observation": "observe", "optimization": "optimize",
    "preparation": "prepare", "preservation": "preserve",
    "processing": "process", "production": "produce", "reduction": "reduce",
    "recommendation": "recommend", "registration": "register",
    "removal": "remove", "replacement": "replace", "resolution": "resolve",
    "restoration": "restore", "retrieval": "retrieve", "review": "review",
    "selection": "select", "separation": "separate",
    "synchronization": "synchronize", "transformation": "transform",
    "utilization": "use", "validation": "validate",
    "verification": "verify",
}


# Used only for candidates. Many matches are not actions ("version", "section").
ACTION_SUFFIX = re.compile(r"(?:tion|sion|ment|ance|ence)$")
BREAKS = {",", ";", ":", "(", ")", "-", "--", "\u2013", "\u2014"}


def is_word(t: Token) -> bool:
    return any(c.isalnum() for c in t.text)


def is_noun(t: Token) -> bool:
    return t.tag.startswith("NN")


def children(s: Sentence, i: int) -> list[int]:
    return [j for j, t in enumerate(s) if t.head == i and j != i]


def subtree(s: Sentence, i: int) -> Span:
    seen, todo = set(), [i]
    while todo:
        j = todo.pop()
        if j not in seen:
            seen.add(j)
            todo += children(s, j)
    first, last = min(seen), max(seen)
    while first < last and not is_word(s[first]):
        first += 1
    while last > first and not is_word(s[last]):
        last -= 1
    return first, last


def noun_stacking(s: Sentence, opts: dict) -> Iterator[Span]:
    for h, head in enumerate(s):
        if not is_noun(head) or head.dep == "compound":
            continue
        first = h
        while first > 0:
            t = s[first - 1]
            joined = t.text == "-" and first >= 2
            modifies = t.dep in {"compound", "nmod"} and first - 1 < t.head <= h
            if not (joined or modifies):
                break
            first -= 1
        # A hyphenated word counts once.
        words, prev_hyphen = [], False
        for t in s[first : h + 1]:
            if t.text == "-":
                prev_hyphen = True
            elif prev_hyphen and words:
                words[-1].append(t)
                prev_hyphen = False
            else:
                words.append([t])
        nouns = [w for w in words if any(is_noun(t) for t in w)]
        proper = all(t.tag.startswith("NNP") for w in nouns for t in w)
        count = len(nouns)
        if opts.get("names_as_one"):  # a run of proper nouns, such as "Power BI", is one name
            named = [all(t.tag.startswith("NNP") for t in w) for w in words]
            count -= sum(a and b for a, b in zip(named, named[1:]))
        if count >= opts.get("min_nouns", 3):
            if not (proper and opts.get("ignore_proper_names", True)):
                yield first, h
    if opts.get("by_tag"):  # a plain run of nouns, in case the parse is wrong
        first = 0
        for i in range(len(s) + 1):
            if i < len(s) and is_noun(s[i]):
                continue
            if i - first >= opts.get("min_nouns", 3):
                if not all(t.tag.startswith("NNP") for t in s[first:i]):
                    yield first, i - 1
            first = i + 1


def nominalization(s: Sentence, opts: dict) -> Iterator[Span]:
    for i, t in enumerate(s):
        lemma = t.lemma.lower()
        known = lemma in NOMINALIZATIONS
        if not is_noun(t) or not (known or opts.get("by_suffix") and ACTION_SUFFIX.search(lemma)):
            continue
        verb = t.head
        light = t.dep in {"dobj", "obj"} and s[verb].lemma.lower() in LIGHT_VERBS
        of = [j for j in children(s, i) if s[j].text.lower() == "of"]
        if light:
            yield min(verb, i), max(verb, i, *of)
        elif of:
            yield i, of[0]


def reduced_clause(s: Sentence, opts: dict) -> Iterator[Span]:
    any_break = opts.get("any_break", False)
    deps = {"acl", "advcl", "ccomp", "xcomp", "dep"} if any_break else {"acl", "advcl"}
    breaks = BREAKS if any_break else {","}
    for i, t in enumerate(s):
        if t.tag not in {"VBG", "VBN"} or t.dep not in deps:
            continue
        if t.text.lower() in PREPOSITION_LIKE:
            continue
        kids = children(s, i)
        if any(s[j].dep in SUBJECTS or s[j].tag in FINITE for j in kids):
            continue
        first, last = subtree(s, i)
        comma = (first > 0 and s[first - 1].text in breaks) or (
            last + 1 < len(s) and s[last + 1].text in breaks
        )
        if comma or not opts.get("require_comma", True):
            yield first, last


def center_embedding(s: Sentence, opts: dict) -> Iterator[Span]:
    found = set()
    for subj, t in enumerate(s):
        verb = t.head
        if t.dep not in SUBJECTS or verb <= subj:
            continue
        # An auxiliary can come before the main verb.
        verb = min([verb] + [j for j in children(s, verb) if j > subj and s[j].dep in {"aux", "auxpass"}])
        for i in range(subj + 1, verb):
            if s[i].dep not in CLAUSES:
                continue
            first, last = subtree(s, i)
            size = sum(is_word(x) for x in s[first : last + 1])
            if first > subj and last < verb and size >= opts.get("min_words", 4):
                found.add((first, last))
    # Report the outermost clause only.
    for a in sorted(found):
        if not any(b != a and b[0] <= a[0] and a[1] <= b[1] for b in found):
            yield a


def result_connective(s: Sentence, opts: dict) -> Iterator[Span]:
    for i, t in enumerate(s[:-1]):
        if t.text.lower() != "so" or s[i + 1].text.lower() in NOT_RESULT:
            continue
        loose = opts.get("any_break", False)
        joined = i > 0 and s[i - 1].text in (BREAKS if loose else {","})
        and_so = i > 1 and s[i - 1].text.lower() == "and" and s[i - 2].text == ","
        if not (joined or and_so):
            continue
        before = any(x.tag in FINITE for x in s[:i])
        after = any(
            x.dep in SUBJECTS and s[x.head].tag[:1] in "VM" and x.head > j
            for j, x in enumerate(s[i + 1 :], i + 1)
        )
        if loose or (before and after):
            yield (i - 2 if and_so else i - 1), i


DETECTORS: dict[str, Callable[[Sentence, dict], Iterator[Span]]] = {
    "noun-stacking": noun_stacking,
    "nominalization": nominalization,
    "reduced-clause": reduced_clause,
    "center-embedding": center_embedding,
    "result-connective": result_connective,
}


def explain(rule: str, s: Sentence, span: Span) -> str:
    part = s[span[0] : span[1] + 1]
    if rule == "nominalization":
        for t in part:
            verb = NOMINALIZATIONS.get(t.lemma.lower())
            if verb and is_noun(t):
                return f'"{t.text}" is an action expressed as a noun. The verb is "{verb}".'
        return "A noun may be used here where a verb would work."
    if rule == "noun-stacking":
        return f'"{part[-1].text}" has several nouns stacked in front of it.'
    if rule == "center-embedding":
        return "This clause separates the subject from its verb."
    if rule == "reduced-clause":
        return "This clause has no subject and no finite verb."
    return 'Two clauses are joined by "so".'
