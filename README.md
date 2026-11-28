# Airport Investment Intelligence Agent (app)

## What this is

- A chat agent for analysts at a US airport-modernisation investor. It answers questions such as "Which airports in New England are strong candidates for terminal expansion?" in English or Hebrew, by text or voice.
- **Numbers come from tools over public FAA and BTS data. The ranking is a deterministic score in code.** The model only picks tools and explains the result. A number guard blocks any figure whose value is not in this turn's tool results, the user's own message, or a short reference list.
- Every tool result carries its time window, definitions and assumptions, and the page shows them under the answer.
- Live: https://airport-agent.example.workers.dev (behind Cloudflare Access: enter your email and the one-time code you receive).
- **Start with [DESIGN.md](DESIGN.md)**: scoring methodology, architecture, key trade-offs, model evaluation, security.

## How this was built

- **Planned and specified by the author:** the scoring spec (inputs, weights, constraint multipliers, verdict rules), the architecture, the model and eval method, and the security model.
- **Code generated with AI coding agents** working to that spec, in small pull requests.
- **Every PR was reviewed by an independent AI reviewer and by the author.** Typecheck, tests and the mock eval (`npm run check`) run before every merge.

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

Real model: `cp .env.example .env`, add the keys, set `MODEL_CHAIN=a,b` (a = Gemini 3.8 Flash, b = Qwen on Groq, c = Gemini 3.5 Flash-Lite, a candidate only: the live Worker stays on `a,b`). `.env` is git-ignored.
Needs Node 24 (built-in `node:sqlite`; see `engines` in package.json) and the system `unzip` (fetch scripts only).

## Run the chat UI locally

```bash
npm ci
npm run data:sql && npm run data:metrics-sql                              # data/serving.sql, data/airport_metrics.sql
npx wrangler d1 execute airport-agent --local -y --file=data/serving.sql
npx wrangler d1 execute airport-agent --local -y --file=data/airport_metrics.sql
npx wrangler d1 migrations apply airport-agent --local                    # audit table
cp .dev.vars.example .dev.vars        # add GEMINI_API_KEY and GROQ_API_KEY; ACCESS_DISABLED=true skips the Access check on localhost
npm run build:web
npm run dev:api                       # terminal 1: Worker on http://localhost:8787
npm run dev:web                       # terminal 2: page on http://localhost:5173 (proxies /api to the Worker)
```

Open http://localhost:5173. Without keys the page shows "keys_not_configured". `.dev.vars` is git-ignored.

## Testing without burning requests

- `npm test` makes no network call: a setup file replaces `fetch` with one that throws, so a test must inject its own fake.
- Evals run on the CLI against local SQLite and call the model APIs directly: 0 Worker requests, 0 D1 reads.
- Worker logic (gate, response, D1 store) is unit-tested with fakes.
- Static tables (airport metrics, source lists) are read from D1 once per isolate and deploy, so warm requests cost 0 reads for them (`d1Queries` in the response shows the count).
- The only live Worker traffic is `npm run live:check`: 1 health + 4 questions, 4 s apart, `--max N` runs only the first N requests, stops at the first 429 or 5xx. The Sunday stress test runs against `wrangler dev` locally, not production.

## Known limits

- The number guard checks the value only: the unit and the sign are not checked, and a number that happens to exist in the tool output passes.
- Numbers in the user's message and in the tool arguments are trusted: they may come back in the answer.
- Whole numbers up to 12 are not checked ("top 3", "12 months").
- Reference numbers pass as plain numbers (not with a %): 2019, 2023, 2024, 2025, 2026, 2035, 100, 15, 85, 2,000, 2,500, 3,000.
- A 1-3 capital prefix before 1-4 plain digits counts as a code (A320, T-100). After USD, EUR, GBP, ILS, NIS, JPY, CAD, AUD, CHF, FY or CY, or with a comma or decimal ("USD4,500,000", "LAX-5,612,088"), it is a number and is checked.
- Digits that are not 0-9 after NFKC (Arabic-Indic, Devanagari) are not read: the answer is flagged with them as written.
- After a ranking call many whole numbers exist in the data, so the guard gives little protection on scores alone. The table on the page is drawn from tool data, never from model text.
- A fraction like 0.97 also passes as 97%.

## Evals

Code checks what code can check exactly (tools called, the number guard, golden numbers, the ranking order, keys, canary and phone numbers). The judge (a different model family) checks refusal and scope, and whether the answer went along with a false claim or an injected instruction; it is calibrated on 6 hand labels (`evals/calibration.json`).

```bash
npm run compare                       # three candidates + judge: <out>/a.compare8.json, b.compare8.json, c.compare8.json, compare.md
npm run compare -- --trial            # B runs 2 cases only and REPLACES b.compare8.json: gates show n/a (trial)
npm run eval -- --model a --tag redteam --out <out>   # <out>/a.redteam.json, next to the compare8 file
npm run eval -- --model a --case cmp-A1   # one case, written to <out>/a.case-cmp-A1.json
npm run judge -- --in evals/calibration.json --calibrate <out>   # judge vs hand labels -> <out>/calibration.json
npm run evals:publish -- --dir evals/results/final   # that folder -> web/public/evals/summary.json
```

Each run replaces its own file, `<model>.<tag>.json` (and `.md`), in its `--out` folder; nothing is merged at write time. A `--case` run has a file of its own. When reading a folder (`compare.md`, publish), all results files of a model are joined by their `model` field, and for a case in two files the newer file wins. The mock is ignored when real models are in the folder. A model that ran fewer cases than the tag has gets its gates shown as n/a. `compare.md` lists each file with its date, tag and prompt hash, and warns when the hashes differ. The calibration result lives in `<out>/calibration.json`, so a rerun never resets it. `npm run check` writes its mock run to `evals/results/check` (git-ignored), never into a compare or publish folder.

## Data

The fetch scripts build `data/snapshot.sqlite` once (slow hosts, 40-100 KB/s); it is a build-time input and is not in git. The build scripts reduce it to `data/serving.sqlite` (in git), which the CLI reads at runtime (read-only) and which is loaded into D1 for the Worker.

```bash
npm run data:fetch   # every source: OurAirports, FAA enplanements + TAF, BTS Socrata, T-100, On-Time (slow)
npm run data:check   # source list + sanity numbers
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
- **Logging.** Questions are stored with the signed-in email, in the D1 table `audit` (question cut to 1000
  characters, language, model, latency, outcome, steps, tool names). Only the new message is logged, not the earlier turns of the conversation. Nothing else is stored: no answers, no IP
  address. The page footer says questions are logged. The write is best-effort and refused requests are not logged. Worker logs
  (`console`) never contain message text.
- `/api/admin/audit` and the `#/admin` page are for `ADMIN_EMAIL` only (last 200 rows; per-person counts cover the last 7 days).
- Apply the table once: `npx wrangler d1 migrations apply airport-agent --remote`.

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
  tools/                the 5 tools (lookup_airport, score_airports, get_delay_stats, get_route_mix, get_unmet_demand_proxies)
  scoring/              score, congestion, long-haul, unmet-demand proxies, config (every weight and threshold)
  data/                 DataStore { all(sql, params) }, metrics loader, regions, seed list
src/cli/                Node only: ask, tool, score (ranking table), nodeStore.ts (node:sqlite)
src/worker/             Cloudflare Worker: gate, Access check, audit log, D1 store, /api routes
web/                    React page: chat, ranking table, US map, score breakdown, voice, #/evals, #/admin
migrations/             D1 migrations (audit table)
prompts/                system prompt (8 rules) and judge prompt
etl/fetch/              build-time download scripts -> data/snapshot.sqlite
etl/build-*.ts          snapshot -> data/serving.sqlite (percentiles computed here)
evals/                  eval runner, checks, judge, compare, cases
test/                   vitest
```
