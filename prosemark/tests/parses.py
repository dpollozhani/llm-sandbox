"""Hand-written parses in spaCy's English label scheme: word|tag|dep|head (1-based), lemma optional."""
from types import SimpleNamespace

RAW = {
 "noun-stacking": ("""Token|NN|compound|2 expiry|NN|compound|6 re|NN|compound|6 -|HYPH|punct|6 authentication|NN|compound|6
   failures|NNS|nsubjpass|8 are|VBP|auxpass|8 logged|VBN|ROOT|8 .|.|punct|8""", "Token expiry re-authentication failures are logged."),
 "nominalization": ("""The|DT|det|2 job|NN|nsubj|3 performs|VBZ|ROOT|3|perform a|DT|det|5 validation|NN|dobj|3 of|IN|prep|5
   the|DT|det|8 config|NN|pobj|6 .|.|punct|3""", "The job performs a validation of the config."),
 "reduced-clause": ("""Validated|VBN|advcl|7 on|IN|prep|1 load|NN|pobj|2 ,|,|punct|7 the|DT|det|6 config|NN|nsubj|7 falls|VBZ|ROOT|7
   back|RB|advmod|7 to|IN|prep|7 defaults|NNS|pobj|9 .|.|punct|7""", "Validated on load, the config falls back to defaults."),
 "center-embedding": ("""The|DT|det|2 config|NN|nsubj|10 ,|,|punct|10 if|IN|mark|6 it|PRP|nsubj|6 is|VBZ|aux|7 missing|VBG|advcl|10
   a|DT|det|9 key|NN|dobj|7 falls|VBZ|ROOT|10 back|RB|advmod|10 to|IN|prep|10 defaults|NNS|pobj|12 .|.|punct|10""", None),
 "result-connective": ("""A|DT|det|2 model|NN|nsubj|4 often|RB|advmod|4 does|VBZ|ccomp|10 n't|RB|neg|4 ,|,|punct|10 so|IN|mark|10
   every|DT|det|9 point|NN|nsubj|10 gets|VBZ|ROOT|10 the|DT|det|13 same|JJ|amod|13 weight|NN|dobj|10 .|.|punct|10""", "A model often doesn't, so every point gets the same weight."),
}
# Rewritten with the second comma as its own token.
RAW["center-embedding"] = ("""The|DT|det|2 config|NN|nsubj|11 ,|,|punct|11 if|IN|mark|7 it|PRP|nsubj|7 is|VBZ|aux|7 missing|VBG|advcl|11
   a|DT|det|9 key|NN|dobj|7 ,|,|punct|11 falls|VBZ|ROOT|11 back|RB|advmod|11 to|IN|prep|11 defaults|NNS|pobj|13 .|.|punct|11""",
   "The config, if it is missing a key, falls back to defaults.")

CLEAN = [
 ("""When|WRB|advmod|4 a|DT|det|3 token|NN|nsubj|4 expires|VBZ|advcl|8 ,|,|punct|8 the|DT|det|7 user|NN|nsubj|8 has|VBZ|ROOT|8|have
   to|TO|aux|10 sign|VB|xcomp|8 in|RP|prt|10 again|RB|advmod|10 .|.|punct|8""", "When a token expires, the user has to sign in again."),
 ("""If|IN|mark|3 that|DT|nsubj|3 fails|VBZ|advcl|6 ,|,|punct|6 we|PRP|nsubj|6 log|VBP|ROOT|6 it|PRP|dobj|6 .|.|punct|6""", "If that fails, we log it."),
 ("""The|DT|det|2 job|NN|nsubj|3 validates|VBZ|ROOT|3 the|DT|det|5 config|NN|dobj|3 .|.|punct|3""", "The job validates the config."),
 ("""The|DT|det|2 config|NN|nsubjpass|4 is|VBZ|auxpass|4 validated|VBN|ROOT|4 when|WRB|advmod|7 it|PRP|nsubj|7 loads|VBZ|advcl|4 .|.|punct|4""", "The config is validated when it loads."),
 ("""If|IN|mark|4 a|DT|det|3 key|NN|nsubj|4 is|VBZ|advcl|9 missing|JJ|acomp|4 ,|,|punct|9 the|DT|det|8 default|NN|nsubjpass|10 is|VBZ|auxpass|10 used|VBN|ROOT|10 .|.|punct|10""", "If a key is missing, the default is used."),
 ("""If|IN|mark|5 the|DT|det|3 config|NN|nsubj|5 is|VBZ|aux|5 missing|VBG|advcl|10 a|DT|det|7 key|NN|dobj|5 ,|,|punct|10 it|PRP|nsubj|10 falls|VBZ|ROOT|10
   back|RB|advmod|10 to|IN|prep|10 defaults|NNS|pobj|12 .|.|punct|10""", "If the config is missing a key, it falls back to defaults."),
 ("""A|DT|det|2 model|NN|nsubj|6 often|RB|advmod|6 does|VBZ|aux|6 n't|RB|neg|6 do|VB|ROOT|6 that|DT|dobj|6 .|.|punct|6""", "A model often doesn't do that."),
 ("""Every|DT|det|2 point|NN|nsubj|4 therefore|RB|advmod|4 gets|VBZ|ROOT|4 the|DT|det|7 same|JJ|amod|7 weight|NN|dobj|4 .|.|punct|4""", "Every point therefore gets the same weight."),
 # Near misses.
 ("""The|DT|det|2 file|NN|nsubjpass|7 stored|VBN|acl|2 in|IN|prep|3 Azure|NNP|pobj|4 was|VBD|auxpass|7 deleted|VBN|ROOT|7 .|.|punct|7""", "The file stored in Azure was deleted."),
 ("""We|PRP|nsubj|2 cache|VBP|ROOT|2 it|PRP|dobj|2 ,|,|punct|2 so|IN|mark|8 that|IN|mark|8 it|PRP|nsubj|8 loads|VBZ|advcl|2 faster|RBR|advmod|8 .|.|punct|2""", "We cache it, so that it loads faster."),
 ("""Azure|NNP|compound|3 Data|NNP|compound|3 Factory|NNP|nsubj|4 runs|VBZ|ROOT|4 it|PRP|dobj|4 .|.|punct|4""", "Azure Data Factory runs it."),
 ("""Users|NNS|nsubj|2 get|VBP|ROOT|2 file|NN|compound|4 access|NN|dobj|2 .|.|punct|2""", "Users get file access."),
]


def words(raw):
    for item in raw.split():
        parts = item.split("|")
        # The comma token is written ",|,|punct|n" and splits normally.
        yield parts[0], parts[1], parts[2], int(parts[3]), parts[4] if len(parts) > 4 else parts[0].lower()


ALL = {text: raw for raw, text in [*RAW.values(), *CLEAN]}


class FakeNlp:
    """Returns spaCy-shaped documents for the sentences above."""

    def __call__(self, text):
        sents, pos, count = [], 0, 0
        while pos < len(text):
            sentence = next(s for s in ALL if text.startswith(s, pos))
            toks, at = [], pos
            for word, tag, dep, head, lemma in words(ALL[sentence]):
                at = text.index(word, at)
                toks.append(SimpleNamespace(text=word, lemma_=lemma, tag_=tag, dep_=dep, idx=at, i=count, is_space=False, h=head))
                at += len(word)
                count += 1
            for t in toks:
                t.head = toks[t.h - 1]
            sents.append(toks)
            pos += len(sentence) + 1
        return SimpleNamespace(sents=sents)
