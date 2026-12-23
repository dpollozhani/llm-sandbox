# prosemark

Prosemark annotates five linguistic patterns in Markdown and plain text. It never edits the text.
The rules are house preferences. They do not define correct English.

## Install

```sh
pip install .
python -m spacy download en_core_web_sm
```

## Use

There are four ways to run it. They share the same rules, parser step and output.

**In Claude Code.** Install the plugin and ask for a prose check. The agent that is already running
does the review. No API key is needed.

**Standalone, with a model.** `review` calls any endpoint that offers the OpenAI chat completions API.

```sh
export PROSEMARK_BASE_URL=https://example.com/v1
export PROSEMARK_MODEL=model-name
export PROSEMARK_API_KEY=...
prosemark review notes.md --format html -o annotated.html
```

The text is sent to that endpoint. The exit code is 1 if the model left something unreviewed.

**Standalone, parser only.** This gives the same result each time.

```sh
prosemark check notes.md
```

**As an HTTP API.** See [HTTP API](#http-api).

## How the review works

1. The parser reads every sentence. It uses strict settings, and looser ones to find more candidates.
2. The text is split into batches of whole paragraphs, with about 800 words or 25 candidates each.
3. The reviewer gives a verdict for every candidate, and can add matches that the parser missed.
4. The code checks that nothing was skipped and that each quote exists in the text.

| | Reviewer agrees | Unsure | Rejects | No review |
|---|---|---|---|---|
| Found with strict settings | high | medium | removed | medium |
| Found with looser settings | medium | low | removed | low |
| Added by the reviewer | low | | | |

Rejected candidates are kept under `rejected` in the JSON output. Candidates and batches are the
same on every run. Verdicts are not.

## Rules

The rules are in `prosemark/rules.yaml`. Each one has a definition, an "avoid" example, a "prefer"
example, its sources and a note on what we decided ourselves. Use `--rules FILE` for a project's own
set. A rule with a new id has no parser support, but the reviewer can still use it.

## HTTP API

The API sends reviews to a model that is deployed in a Microsoft Foundry project.

```sh
pip install ".[api]"
export PROSEMARK_SERVICE_KEY=...        # or use Entra ID, see below
export FOUNDRY_PROJECT_ENDPOINT=https://NAME.services.ai.azure.com/api/projects/PROJECT
export FOUNDRY_MODEL_NAME=deployment-name
uvicorn prosemark.api:app --workers 1 --no-access-log
```

| Request | Result |
|---|---|
| `POST /jobs` with `{"text": "...", "format": "markdown", "review": true}` | 202 and a job `id` |
| `GET /jobs/{id}` | `status` is `queued`, `running`, `done` or `failed`, with a `result` or an `error` |
| `GET /health` | 200, without sign-in |

`format` is `markdown` (default) or `plain`. With `"review": false` only the parser runs, and the text
is not sent to a model. This also works without the two Foundry variables. `/docs` has a page for
trying the API. The result is the same JSON as `--format json`. `complete` is false if the model
left something unreviewed, and `ignored` lists the entries that were refused.

**Model.** The model must support chat completions in Foundry. Claude models use another API there
and do not work yet.

**Callers.** Choose one of these. The service does not start with neither or both.
- *Shared key, for testing:* set `PROSEMARK_SERVICE_KEY`. Callers send it in the `X-API-Key` header.
- *Entra ID:* set `ENTRA_TENANT_ID` and `ENTRA_CLIENT_ID`, the client id of the app registration of this
  API. Callers send an access token as `Authorization: Bearer ...`. They need the app role
  `Prosemark.User`, and can only read their own jobs.

The app registration for Entra ID needs:
1. `requestedAccessTokenVersion` set to 2 in the manifest. Version 1 tokens are refused.
2. An app role with the value `Prosemark.User`, for users and, if other systems call the API, applications.
3. An exposed scope, such as `access_as_user`, so that clients can request a token for a user.
4. "Assignment required" turned on in its enterprise application, and the role assigned to users or groups.

**Sign-in to Foundry.** This is separate from the callers, who do not need access to Foundry.
The Foundry SDK uses Entra ID, not an API key. The identity needs the role Foundry User (formerly
Azure AI User) on the Foundry resource.
- On Azure Container Apps, use a managed identity.
- Elsewhere, such as Render, use a service principal: set `AZURE_TENANT_ID`, `AZURE_CLIENT_ID` and
  `AZURE_CLIENT_SECRET`.
- On your own computer, `az login` is enough.

**Jobs are kept in memory.** Run one process and one replica, and do not scale to zero during a job.
A restart loses all jobs. A finished job is kept for an hour. It is then removed at the next request.

**Logging.** Only the time, text length, status and duration of each job are logged. Keep
`--no-access-log`, and do not set `OPENAI_LOG` or `AZURE_AI_PROJECTS_CONSOLE_LOGGING`.

**Limits.** 500,000 characters for a text, 50,000 for a paragraph, and 100 jobs in memory.

## Limits

- English only.
- Headings, tables, code blocks and front matter are skipped.
- With strict settings, the nominalization rule uses a fixed list of nouns in `detect.py`.

## Test

```sh
pip install ".[api,dev]"
python -m pytest
```
