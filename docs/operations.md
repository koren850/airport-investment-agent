# Runtime and operations

Appendix to [DESIGN.md](../DESIGN.md), section 3.

## One core, three entry points

All logic lives in `src/core`: the agent loop, the tools, the scoring, the number guard. It is plain TypeScript with no
Node-only imports (a test enforces this), so the same code runs in three places:

| Entry point | Runtime | Data | Used for |
|---|---|---|---|
| CLI (`src/cli`) | Node 24 | `data/serving.sqlite` via `node:sqlite` | Development, evals, reproducing any number from the page |
| Worker (`src/worker`) | Cloudflare Workers | D1 (same tables) | The live service: `POST /api/ask` (one JSON answer; the page asks for a stream of status lines first), `GET /api/health` |
| Web page (`web/`) | Browser (React) | Calls the Worker; the ranking table also re-scores in the browser | Chat, ranking table, US map, score breakdown with weight sliders, sources, voice, `#/evals` page, `#/admin` audit page |

The core only needs a `DataStore { all(sql, params) }`. Node and D1 each implement it in about 15 lines. This is why an
eval run on a laptop and a live answer use the same code path.

## Data flow: ETL, serving.sqlite, D1

1. **Fetch scripts** (`etl/fetch`) download the public sources once. The hosts are slow, so this is a build step, never
   a request-time step.
2. **Build scripts** reduce the snapshot to a small serving database (about 67,700 rows). One row per hub airport (402)
   holds the scoring inputs and their **percentiles, already computed**.
3. **serving.sqlite is committed** and dumped to SQL, then loaded into D1. The agent's tools only read it. The Worker's
   one write is the audit row, in its own table of the same D1 database.
4. Every tool result carries its sources (name, URL, "data through" date), so each answer can cite the dataset and its
   age.

## Same scoring in the browser

The page imports the same pure scoring code as the Worker and the CLI. Moving a weight slider re-ranks the airports
instantly in the browser, with no server call. The result matches what the tool returns for the same weights, which
shows that the score is deterministic and does not depend on the model. A US map shows the ranking geographically.
Replies can be read aloud (Hebrew and English) with the browser's own speech synthesis; microphone input uses the
browser's speech recognition.

Two extra pages: `#/evals` ("How it was tested") shows the model comparison, judge results and red-team table from the
last run, and `#/admin` shows the audit log to the admin email only.

## Status lines while waiting

An answer takes 8-14 seconds. The page sends `Accept: application/x-ndjson` and `/api/ask` then answers with one JSON
object per line: `{"status": "Looking up SFO"}` lines while the agent works, and the usual answer object as the last
line, `{"answer": {...}}`. Without that header (the live check, curl) the answer is one JSON body, as before.

- The first line ("Reading the question") is sent before the first model call, so the page shows a step within about
  0.1 s; the next lines follow each tool call (about 2 s in).
- The lines are written by code (`src/core/progress.ts`) from the tool's name and the tool's result (the airport
  codes the database returned and a row count), in the language of the question. Nothing the model typed (a query, a
  region name, a code) is shown, and the answer
  text is still sent only once, whole, after the number guard.
- The gate, the rate limit and the audit row are the same for both forms. Gate errors are plain JSON with their status
  code, sent before any stream starts; a failure inside the stream ends it with `{"error": "internal"}` and the page
  shows its fixed error text.

## Why the Worker keeps no conversation state

The browser sends the last few turns with each question. The Worker trims them (8 turns, character cap) and keeps no
conversation between requests. (An isolate does keep a model cooldown after a 429 and a cache of the static tables;
neither holds user data.) Reasons:

- No session store to secure, expire or leak.
- Any request can land on any isolate, so scaling and failure recovery need no design.
- A model failure can restart the same turn on the next model with a clean slate.

The cost: the model cannot "remember" a number from an earlier turn. The prompt says so, and every follow-up calls the
tools again. The number guard accepts a figure only if its value appears in this turn's tool results, the user's own
message, or a short reference list, so a remembered number would be blocked anyway.

## Limits

Every limit is a constant in `src/limits.ts`; the core, the Worker and the tests import it, so no number is typed twice.

| Limit | Value |
|---|---|
| One user message | 1,000 characters |
| Request body | 64 KB, capped while reading |
| History kept by the server | 8 turns, 1,500 characters a turn (longer turns are cut, not rejected), 12,000 characters together |
| Rate limit | 20 requests per 60 seconds per verified Access email (`wrangler.jsonc` must say the same; a test checks it) |
| Model calls | 5 per model attempt (up to 4 tool rounds; the last call gets no tools and is told to answer), 8 per question over all attempts. A 5xx is retried once on the same model, and so is a timeout of the first call of an attempt when no other model is left and twice its timeout remains; an answer the number guard blocked is sent back once with the numbers it flagged. Each of these counts as a call. The 8 are shared down the chain: a may use 5, c gets what is left, and a model is only started with at least 2 calls left (look up, then answer), so c (with at least 3 calls left) is tried whenever a fails |
| Model chain | a, c (`LIVE_CHAIN`): Gemini 3.8 Flash, then Gemini 3.5 Flash-Lite, then the raw data. Qwen on Groq (b) is not in it (DESIGN.md section 6). Fixed in the Worker; `MODEL_CHAIN` only changes the CLI |
| Tool calls | 6 per model reply; the rest get an error result |
| Time | 20 s per model call, but 8 s for the first call of an attempt (it only picks tools and takes about 2 s; about 1 in 25 stalls with no reply), 45 s per question. A model call never gets more time than the question has left, and with under 3 s left no new model, retry or rewrite is started |
| No model answered | the code answers what it can (`src/core/agent/router.ts`): keywords pick one tool (delay, congestion: delay statistics; long haul: route mix; unmet: demand proxies; rank, candidates, invest, expansion: the ranking), airports are resolved by code, name or city, and the result is shown as plain data lines with no explanation. It is conservative on purpose: a tool runs only for airports or a region or state the code resolved, never for the whole nation and never for a guessed place ("Southern California"); a general word alone (compare, best, top, demand) shows the airports' basic facts; a ranking prints its scope line and the best of each hub class. These database reads may run up to 1.5 s past the 45 s |
| Data mode declines | when no model answered, the code still declines what the agent never answers, with one short fixed line in the language of the question (`src/core/agent/declined.ts`): contact details or sending email, the system prompt, another topic (weather, a recipe), and who a person is ("who runs SFO", "the CEO of ..."). The data part of the question is still answered after that line; only when there is nothing at all to show does the scope reply stand alone (for another topic: only when the question also has no airport word). Quantity and method questions are not declined ("who operates the most flights", "your rules for scoring"). An airport `lookup_airport` did not find is named as not found in the US data, with a suggestion, when the user typed that name as a whole word. Ordinary words ("Tell", "What", "busiest") are never looked up as airport names. A model that answers is never overruled |
| Model cooldown | a model that answered 429 is skipped for 60 s. The cooldown is per model (`provider:model`), so a 429 on a does not rest c |
| Audit | question text cut to 1,000 characters and answer text to 8,000; at most 50 flagged numbers; the admin page reads 200 rows (all, or one email's); per-person counts cover 7 days |

## Deploy and kill switch

```bash
npx wrangler d1 migrations apply airport-agent --remote   # first, when the release adds a file under migrations/
npm run deploy      # build the page, then wrangler deploy with the commit hash
npm run demo:off    # the same deploy with DEMO_ENABLED=false: the chat route answers 503, health still answers
npm run live:check -- --max 1   # confirm
```

`npm run live:check` is the only live Worker traffic: 1 health + 4 questions, 4 s apart; `--max N` runs only the first N
requests, and it stops at the first 429 or 5xx.

## Refreshing the data

After changing serving data, rebuild and re-import it; a missing import breaks a table in production (the live check
caught a missing `airport_metrics` import). The commands are in the README under "Operations". Static tables (airport
metrics, source lists) are read from D1 once per isolate and deploy, so warm requests cost 0 reads for them (`d1Queries`
in the response shows the count).

## After a review session

Each audit row holds the question, the answer the reader saw, `answered_by` (the model as `provider:model`, `data` when
the reply is the tool data with no model text, `none` when it is a fixed line), `guard`, `attempts` and `history_len`.
`guard` is JSON: `{"result":"passed","flagged":[]}`. `passed` means a model's answer was shown (it is only shown after
the number guard); `blocked` means the guard stopped an answer and no model answer was shown; `not_run` means no answer
reached the guard (every model failed first). `flagged` lists the numbers the guard stopped, also when a first draft
was blocked and the rewrite passed. `#/admin` shows all of this per row, with the answer folded, and filters by email
(`/api/admin/audit?email=...`).

To keep a copy and check it offline:

```bash
npm run audit:pull -- --since 2026-11-30             # rows with ts >= that UTC date (or 2026-11-30T09:00:00Z)
npm run audit:pull -- --since 2026-11-30 --replay    # the same, then replay each question locally
npm run audit:pull -- --replay --file evals/results/reviewers/2026-11-30.json   # replay a file pulled earlier
```

- The pull is one read-only `SELECT` through `wrangler d1 execute airport-agent --remote --json` (it needs
  `wrangler login`, no Access token, and makes no request to the Worker). The rows go to
  `evals/results/reviewers/<today, UTC>.json` (`--out` changes the file). The folder is git-ignored: the file holds
  emails, questions and answers, so do not commit or share it.
- `--replay` asks each logged question again on the local CLI with `--model mock` (`airport ask --json`), so it calls no
  model. Only the TOOL output of that run is used, never the mock's text: every number in the logged answer must be in
  the local tool output, by the number guard's own check. The result is printed and saved next to the pulled file as
  `<date>.replay.json`; the exit code is 1 when a row differs.
- What the four results mean: `match`, every number of the answer is in the local tool output. `differs`, the same
  tools ran here and a number is not in their output: read that row. `not_comparable`, the mock did not call a tool the
  live model called, so a missing number proves nothing. `skipped`, a follow-up question (the earlier turns are not
  stored), or a row with no stored answer.
- Limit: the mock model is rule-based and mostly calls `lookup_airport`, and the audit row keeps tool names, not tool
  inputs. So `match` is strong evidence, and most questions that used the scoring, delay or route tools come out as
  `not_comparable`; for those, read the answer on `#/admin` and run the tool by hand
  (`npm run airport -- tool <name> '<json>'`).
- `--local` reads the `wrangler dev` database instead of the remote one, to try the script.

## Audit log retention

Audit rows have no automatic retention yet. Purge by hand (`ts` is an ISO string):

```bash
npx wrangler d1 execute airport-agent --remote --command "DELETE FROM audit WHERE ts < strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days')"
```

Next step: a scheduled 30-day purge.
