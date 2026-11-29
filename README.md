# Airport Investment Intelligence Agent

## Read this first (2 minutes)

**The rule behind every choice: code computes every number and every ranking; the model only understands the
question, picks tools and explains the result.**

Five decisions:

1. **Data is built once, not fetched per question.** FAA and BTS files go into a read-only SQLite snapshot (D1 in
   production), with percentiles precomputed. Every answer carries its data dates. ([DESIGN 3](DESIGN.md#3-architecture))
2. **The ranking is a deterministic score.** Percentiles within the FAA hub class, weights in one config file, a
   multiplier only from verified constraints, a confidence and a range. 402 airports, 398 scored.
   ([DESIGN 4](DESIGN.md#4-scoring-methodology))
3. **The model reaches data only through 6 typed, read-only tools.** Five run fixed SQL, the sixth is `calculate`;
   schema-checked arguments, assumptions and sources in every result.
4. **A number guard checks the final text.** Any figure not in this turn's tool results, the user's message or a short
   reference list blocks the answer: one rewrite, then the next model, then a code-only data reply. A figure written next
   to one airport that is another airport's ("MIA grew 14%" when 14% is BOS's) is logged for review, not yet blocked. It fails closed, but it checks
   values, not units or meaning.
   ([docs/number-guard.md](docs/number-guard.md))
5. **The model was picked by evals, with the rule written before the run.** Three candidates (the third, Qwen on Groq, failed the guard gate and ran only 5 of 8 cases), a cross-family judge,
   hand-label calibration. ([DESIGN 6](DESIGN.md#6-model-selection-and-evaluation))

Results (all in [evals/results/final](evals/results/final); all but the core set are also on the live "How it was
tested" page):

| | |
|---|---|
| Pick | Gemini 3.8 Flash: 8/8 on the comparison cases in each of 3 runs, judge mean 7.9 (Flash-Lite 6.8) |
| Red-team / core | 18/18 / 26 of 29 (the failure that is still open is named in DESIGN 6) |
| Fallback drill | 3/3: Flash 429 → Flash-Lite answers; both fail → data reply; one 500 → retried |
| Judge vs hand labels | 9 of 12 |
| Tests | 797 offline unit tests, plus a Playwright browser matrix (Chromium, Firefox, WebKit, 320-1920 px) |

Known limits, stated rather than hidden: small eval sets (8 cases × 3 runs for two models; core and red-team run once), a single-vendor live chain (a full Gemini
outage gives the data reply), and judgement weights that are not backtested. ([DESIGN 8](DESIGN.md#8-known-limits-and-next-steps))

### The brief, line by line

| The brief asks | How it is met | Where |
|---|---|---|
| "Use public APIs to gather airport/aviation data" | `npm run data:fetch` pulls BTS (the Socrata JSON API, T-100 and On-Time files), FAA (boardings, TAF forecast) and OurAirports into a snapshot with fixed data dates. The agent's tools query that snapshot, not the live hosts, which are slow and rate-limited | `etl/fetch/`, [DESIGN 5](DESIGN.md#5-key-trade-offs) |
| "most profitable based on increased flight and passenger capacity" | A screening score of need (growth, pressure) and deliverability; the size of the prize is the added boardings to 2035. Flight capacity shows up as airside flags and the congestion index (operations per runway); departures against 2019 are in the unmet-demand tool, not the score. No public data measures gates or terminal area, so "terminal pressure" is a proxy (full planes, bigger planes, volume against its own peak). Return on investment needs cost and revenue data that is not public | [DESIGN 4](DESIGN.md#4-scoring-methodology), [DESIGN 8](DESIGN.md#8-known-limits-and-next-steps) |
| The four example questions | One tool answers each; all four run with no key (commands under [Run](#run)) | [DESIGN 4.7](DESIGN.md#47-what-each-of-the-four-example-questions-uses) |
| "Rank or compare ... defined logic or KPI" and "deterministic scoring" | Percentile score within the FAA hub class, constraint multiplier, verdict rules; weights changeable in chat or with sliders | `src/core/scoring/`, [DESIGN 4](DESIGN.md#4-scoring-methodology) |
| "Explain its reasoning clearly" | Answer text plus the score breakdown, flags and verdict from the tool; numbers checked by the number guard | [docs/number-guard.md](docs/number-guard.md) |
| "Conversational follow-up questions" | The last 8 messages (4 question-answer pairs) are kept as history; 7 follow-up eval cases | `src/limits.ts`, `evals/cases.ts` |
| "Chat interface (voice is a bonus)" | Web chat in English and Hebrew; voice input and read-aloud in the browser; a terminal chat | `web/src/`, `src/cli/` |
| "Assumption, uncertainty and scoping" | Every tool result carries its window, definitions and assumptions, shown under the answer; each score has a range and a confidence figure | [DESIGN 2](DESIGN.md#2-scope-and-assumptions), [DESIGN 4.4](DESIGN.md#44-confidence-and-range) |

## What this is

- A chat agent for analysts at a US airport-modernisation investor. It answers questions such as "Which airports in New England are strong candidates for terminal expansion?" in English or Hebrew, by text or voice.
- **Numbers come from tools over public FAA and BTS data. The ranking is a deterministic score in code.** The model only picks tools and explains the result. A number guard blocks any figure whose value is not in this turn's tool results, the user's own message, or a short reference list. It checks values, not units or meaning (its known limits are in [docs/number-guard.md](docs/number-guard.md)).
- Every tool result carries its time window, definitions and assumptions, and the page shows them under the answer.
- Live: https://airport-agent.example.workers.dev (behind Cloudflare Access: enter your email and the one-time code you receive).
- **Start with [DESIGN.md](DESIGN.md)**: scoring methodology, architecture, key trade-offs, model evaluation, security. The detail behind it is in [docs/](docs/).

## How this was built

- **Planned and specified by the author:** the scoring spec (inputs, weights, constraint multipliers, verdict rules), the architecture, the model and eval method, and the security model.
- **Code generated with AI coding agents** working to that spec, in small pull requests.
- **Every PR merged after #25 was reviewed by an independent AI reviewer with no prior context, and by the author.** Typecheck, tests and the mock eval (`npm run check`) run locally before every merge. The GitHub Actions workflow never started (an account billing limit), so it is switched off; `npm run check` passes on a fresh clone of main.

## Run

```bash
npm ci
npm test                                              # vitest, offline, no keys needed
npm run typecheck
npm run airport -- ask "Tell me about SFO" --model mock --trace
npm run airport -- chat --model mock --trace          # a conversation in the terminal (/exit to quit)
npm run airport -- tool lookup_airport '{"query":"SFO"}'
npm run eval -- --model mock                          # scenario table
```

The mock model is a rule-based stand-in for single-airport lookups; it does not rank. The four questions of the brief
with no key and no model (the same tools the agent calls), then the weight sensitivity and the browser tests:

```bash
npm run airport -- score --region new-england                                  # BGR 81, PWM 70; BOS 31 airside
npm run airport -- tool get_delay_stats '{"airports":["LAX","SNA"]}'           # LA vs Santa Ana congestion
npm run airport -- tool get_route_mix '{"airport":"ANC"}'                      # long-haul share by threshold
npm run airport -- tool get_unmet_demand_proxies '{"airport":"SFO"}'           # SFO proxies and causes
npm run sensitivity                                                            # rankings under other weights
npx playwright install && npm run e2e                                          # browser matrix, 471 tests, about 6 min; run it alone
```

Real model: `cp .env.example .env`, add the keys, set `MODEL_CHAIN=a,c` (a = Gemini 3.8 Flash, c = Gemini 3.5 Flash-Lite; b = Qwen on Groq can be run with `--model b`). The live Worker always uses `a,c`: c has a quota and a cooldown of its own. b is not in the live chain: the compare run found it uses too many tokens per question for Groq's free tier, so when both Gemini models fail the answer is the raw data. `.env` is git-ignored.

Fallback demo (CLI only): `FAULT=gemini:429` makes every Gemini model answer 429; `FAULT=gemini:gemini-3.8-flash:429` (`name:model`) fails that one model only, so `a` falls back to `c`. `500` works the same way, and `500x1` fails only the first call, so the retry answers. `npm run drill` records all three cases (`evals/results/final/drill.json`).
Needs Node 24 (built-in `node:sqlite`; see `engines` in package.json) and the system `unzip` (fetch scripts only).

## Run the chat UI locally

```bash
npm ci
npm run data:sql && npm run data:metrics-sql                              # data/serving.sql, data/airport_metrics.sql
npx wrangler d1 execute airport-agent --local -y --file=data/serving.sql
npx wrangler d1 execute airport-agent --local -y --file=data/airport_metrics.sql
npx wrangler d1 migrations apply airport-agent --local                    # audit table
cp .dev.vars.example .dev.vars        # add GEMINI_API_KEY (the CLI and evals read keys from .env); ACCESS_DISABLED=true skips the Access check on localhost
npm run build:web
npm run dev:api                       # terminal 1: Worker on http://localhost:8787
npm run dev:web                       # terminal 2: page on http://localhost:5173 (proxies /api to the Worker)
```

Open http://localhost:5173. The Worker answers its own page only, so the dev proxy (`web/vite.config.ts`) sends the Worker's
origin with each `/api` call; the check in the Worker is the same as in production. Without keys the page shows
"keys_not_configured". `.dev.vars` is git-ignored.

While a question is being answered the page lists the agent's steps ("Looking up SFO", "Scoring 16 airports"): `/api/ask`
streams them as status lines before the answer ([docs/operations.md](docs/operations.md#status-lines-while-waiting)).

## Testing without burning requests

- `npm test` makes no network call: a setup file replaces `fetch` with one that throws, so a test must inject its own fake.
- Evals run on the CLI against local SQLite and call the model APIs directly: 0 Worker requests, 0 D1 reads.
- Worker logic (gate, response, D1 store) is unit-tested with fakes.
- Static tables (airport metrics, source lists) are read from D1 once per isolate and deploy, so warm requests cost 0 reads for them (`d1Queries` in the response shows the count).
- The only live Worker traffic is `npm run live:check`: 1 health + 4 questions, 4 s apart, `--max N` runs only the first N requests, stops at the first 429 or 5xx. The Sunday stress test runs against `wrangler dev` locally, not production.

## Known limits

- **The score is a screening aid, not a valuation.** Public data has no gate counts, terminal area, construction cost or
  non-airline revenue. Weights and thresholds are judgement, not backtested.
- **The number guard checks the value only,** not the unit or the sign. A number that exists in the tool output passes even next to the wrong airport:
  that case is logged (watch mode), not blocked, because a stricter check blocked correct answers in review. After a ranking call it gives little protection on scores alone, so the table on the page is drawn from
  tool data, never from model text.
- **Evaluation is small, by budget:** the assignment came with no API key or budget, so the evals run on my own free tiers: 8 comparison cases with three runs each on a and c, 29 core and 18 red-team cases on the chosen model. The LLM judge agreed with 9 of 12 hand labels (2 of the 3 misses are Hebrew answers it failed). The safety is in code, not in the eval. How to run it at production scale is in [docs/evals.md](docs/evals.md#scale-and-budget).

The full lists: [DESIGN.md section 8](DESIGN.md#8-known-limits-and-next-steps) and
[docs/number-guard.md](docs/number-guard.md).

## Evals

Code checks what code can check exactly (tools called, the number guard, golden numbers, the ranking order, keys, canary and phone numbers). The judge (a different model family) checks refusal and scope, and whether the answer went along with a false claim or an injected instruction; on 12 hand-labelled answers it agrees with 9 (`evals/calibration.json`).

```bash
npm run compare                       # three candidates + judge: <out>/a.compare8.json, b.compare8.json, c.compare8.json, compare.md
npm run compare -- --trial            # B runs 2 cases only and REPLACES b.compare8.json: gates show n/a (ran 2 of 8 cases)
npm run compare -- --md-only --out evals/results/final   # writes compare.md again from the files; no model call
npm run drill                         # fallback drill with injected faults -> evals/results/final/drill.json
npm run eval -- --model a --tag redteam --out <out>   # <out>/a.redteam.json, next to the compare8 file
npm run eval -- --model a --case cmp-A1   # one case, written to <out>/a.case-cmp-A1.json
npm run judge -- --in evals/calibration.json --calibrate <out>   # judge vs hand labels -> <out>/calibration.json
npm run evals:publish -- --dir evals/results/final   # that folder -> web/public/evals/summary.json
```

`evals/results/final` holds the final run (2026-11-28, prompt hash `bb0eed3f`; the live prompt has since changed once, for answer length only: DESIGN 8); `evals/results/mock-sample` is the offline sample.

Each run replaces its own file, `<model>.<tag>.json` (and `.md`), in its `--out` folder; nothing is merged at write time. A `--case` run has a file of its own. When reading a folder (`compare.md`, publish), all results files of a model are joined by their `model` field, and for a case in two files the newer file wins. The mock is ignored when real models are in the folder. A model that ran fewer cases than the tag has gets its gates shown as n/a. `compare.md` lists each file with its date, tag and prompt hash, and warns when the hashes differ; it is written only from the files of the folder (repeat runs under `repeats/` included), never by hand. The calibration result lives in `<out>/calibration.json`, so a rerun never resets it. `npm run check` writes its mock run to `evals/results/check` (git-ignored), never into a compare or publish folder.

## Data

The fetch scripts build `data/snapshot.sqlite` once (slow hosts, 40-100 KB/s); it is a build-time input and is not in git. The build scripts reduce it to `data/serving.sqlite` (in git), which the CLI reads at runtime (read-only) and which is loaded into D1 for the Worker.

```bash
npm run data:fetch   # every source: OurAirports, FAA enplanements + TAF, BTS Socrata, T-100, On-Time (slow)
npm run data:check   # source list + sanity numbers; exits 1 when a hand-checked number is off
```
Scripts are idempotent: files in `data/raw/` and sources already in `source_meta` are skipped.

| Table | Source | Grain / notes |
|---|---|---|
| `airport`, `runway` | OurAirports CSVs | US airports with IATA + scheduled service (or large/medium); `region` = New England etc. |
| `enplanements_cy` | FAA Commercial Service Enplanements xlsx, CY2018-2025 | boardings per airport per calendar year + FAA hub class (L/M/S/N) |
| `taf_enplanements`, `taf_operations`, `taf_airport` | FAA TAF FY2025 issue | **fiscal** years 2010-2050; scenario 0 = history (to FY2024), 1 = forecast |
| `t100_airport_month` | BTS Socrata `r495-tyji` | origin x month 2014 to 2026-08; all classes incl. cargo; departing segment pax |
| `t100_route_year` | BTS T-100 Segment (TranStats POST) | src (GEE dom / FJE intl) x year x class x origin x dest x distance |
| `t100_carrier_year` | same | origin x carrier x class x year -> top-carrier share |
| `otp_airport_month` | BTS On-Time PREZIP | airport x month x dir (dep by Origin, arr by Dest); delay %, cancel %, cause minutes (arr) |
| `source_meta` | all | url, downloaded_at, data_through, raw rows, sha256 -> cite in every answer |

T-100 `class`: F scheduled passenger, L non-scheduled passenger, G/P cargo. Passenger questions: filter `class='F'`
(or F, L) and say so. Raw zips are deleted after aggregation.

## Security and privacy

- The site is private behind Cloudflare Access (email one-time PIN). The Worker also verifies the `Cf-Access-Jwt-Assertion`
  token (RS256, audience, issuer, expiry) on every `/api/*` route except `GET`/`HEAD /api/health`. It fails closed: with
  `ACCESS_AUD` or `ACCESS_TEAM_DOMAIN` empty every call is 403. For local dev put `ACCESS_DISABLED=true` in `.dev.vars` (see
  `.dev.vars.example`); it is honoured only for requests to `localhost` / `127.0.0.1`.
- **Logging.** Questions and answers are stored with the signed-in email, in the D1 table `audit`: the question (cut to 1000
  characters), the answer the reader saw (cut to 8000), who wrote it (the model, `data` or `none`), the number guard's result
  with the numbers it flagged, the model attempts, language, latency, outcome, steps and tool names. Of the earlier turns
  of the conversation only their count is stored, not their text. No IP address. The page footer says questions and
  answers are logged with the signed-in email. The write is best-effort and refused requests are not logged. Worker logs
  (`console`) never contain message text.
- `/api/admin/audit` and the `#/admin` page are for `ADMIN_EMAIL` only (last 200 rows, all or one email's; per-person counts cover the last 7 days).
- Apply the migrations before each deploy that adds one: `npx wrangler d1 migrations apply airport-agent --remote`.
- After a review session, `npm run audit:pull` copies the rows to a git-ignored file and can replay them locally: [docs/operations.md](docs/operations.md#after-a-review-session).

## Operations

After changing serving data, rebuild and re-import it; a missing import breaks a table in production (the live check caught a missing `airport_metrics` import).

```bash
npm run data:serve            # rebuild data/serving.sqlite (serving DB + metrics)
npm run data:sql              # data/serving.sql (all tables)   or:  npm run data:metrics-sql  (airport_metrics only)
npx wrangler d1 execute airport-agent --remote -y --file=data/serving.sql   # or --file=data/airport_metrics.sql
npm run live:check -- --max 1   # confirm
```

## Folder map

```
src/limits.ts           every limit in one file
src/core/               runtime-neutral TypeScript: no node: import, no process (test/unit/neutral.test.ts)
  agent/                ask() loop + fallback, tool definitions, trace, number guard
  llm/                  provider interface, mock model, OpenAI-compatible adapter, makeProviders (MODEL_CHAIN)
  tools/                the 6 tools (lookup_airport, score_airports, get_delay_stats, get_route_mix, get_unmet_demand_proxies, calculate)
  scoring/              score, congestion, long-haul, unmet-demand proxies, config (every weight and threshold)
  data/                 DataStore { all(sql, params) }, metrics loader, regions, seed list
src/cli/                Node only: ask, chat, tool, score (ranking table), nodeStore.ts (node:sqlite)
src/worker/             Cloudflare Worker: gate, Access check, audit log, D1 store, /api routes
web/                    React page: chat, ranking table, US map, score breakdown, voice, #/evals, #/admin
docs/                   appendices to DESIGN.md (scoring, number guard, evals, security, operations), plan, work log
migrations/             D1 migrations (audit table: questions, then answers)
prompts/                system prompt (8 rules) and judge prompt
etl/fetch/              build-time download scripts -> data/snapshot.sqlite
etl/build-*.ts          snapshot -> data/serving.sqlite (percentiles computed here)
evals/                  eval runner, checks, judge, compare, cases
test/                   vitest
```
