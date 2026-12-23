# Handoff

**Goal.** A tool that annotates specific patterns, defined in linguistics, that are common in LLM prose.
It is used during development or as a standalone tool.

**Current state.** The HTTP API is built (`api.py`, `auth.py`, `foundry.py`) but not deployed.
The plugin and the command line tool stay as they are unless the user says otherwise.

**Decisions**
- Rules are framed as prefer/avoid. We choose them, and the tool is not an arbiter of English.
- The tool annotates and does not rewrite. Positions refer to the original file.
- spaCy proposes candidates and the LLM judges them. spaCy is kept for repeatable candidates and for
  covering long texts, not because its parses are the most accurate available.
- There are two entry points with one core. In a harness, the running agent is the reviewer.
  Standalone, `prosemark review` calls a model. Both get the same prompt from `prosemark batch`.
- The API is another thin layer next to `cli.py`. `check`, `review` and `merge` take and return strings
  and dictionaries, and only `cli.py` handles the user's files.
- There is no agent framework. The flow is fixed: scan, review in batches, merge.
- Confidence comes from how the match was found and from the verdict, not from the LLM's own estimate.
- The reviewer is told whether a candidate is strict. It does not get the parse, because it might
  then accept the parser's analysis without judging the sentence.
- Version 1 covers Markdown and plain text in English.
- The API uses job ids with polling. Every request is a job, also for the parser only.
- Jobs are kept in memory, so there is one process and one replica. Use shared storage before scaling out.
- The model comes from the server's configuration, through the Foundry SDK. The caller cannot choose it.
- For each job, only the time, text length, status and duration are logged. Errors do not quote the text.
- Callers use one shared key (testing) or Entra ID with the app role `Prosemark.User`. The API validates
  the token itself, so it works on any host and does not trust identity headers from a proxy.
- A caller can only read their own jobs. With the shared key, everyone is the same caller.
- In Azure the network will probably be restricted as well.
- Hosting is Render for testing, and Azure Container Apps later. The code may move to its own repository.
- A product name counts as one noun. The strict setting treats a run of proper nouns as one name. The
  looser setting counts every noun, because the parser's tags for names vary, and the reviewer decides.

**Not done**
- The API has not called a real Foundry model. The tests use the real SDK against a local server.
- Entra ID sign-in has only been tested with tokens that the tests sign themselves.
- The Docker image has not been built.
- With the real parser, the noun-stacking example is found, but the quote lacks its first word, "Token".
- Sentence fragments in lists give some wrong center-embedding matches, such as "if you use it".
- `review` has not been tested against a real model.
- The looser settings are guesses. On this repository's documents they gave about 1.5 times as many matches.
- PDTB-3 manual: sections 4.2.2 and 5.6.2 are cited from its table of contents. The site was down.
  Check the definition of Cause.Result there.
- Quirk et al. (1985) is cited through Sleeman (2017), and Halliday (1966) through Yang (2020).
- There is no Codex manifest yet, and Copilot Cowork is untested.

**Next**
1. Deploy to Render with `render.yaml` and run a review with a real Foundry model.
2. Measure how long reviews take. Batches run one after another. Measure before making this parallel.
3. For Azure Container Apps, create the app registration (see the README) and test with a real token.
4. Annotate about 50 passages by hand and compare `check` and `review` against them.
   For each missed match, note whether spaCy never proposed it or the reviewer rejected it.
   If parse errors cause most misses, try `--parser en_core_web_trf`.
5. Decide on thresholds for each type of text.
