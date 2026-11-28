# Airport Investment Intelligence Agent (app)

Chat agent that helps analysts at a US airport-modernisation investor find airports where terminal
expansion pays off. The model only fetches, explains and answers follow-ups; **numbers come from tools over public
data, and the ranking is a deterministic score in code**.

Status: **starter** (built Thu 26 Nov). Infra + data are done; the analysis logic is the Saturday work.
Assignment: `../ASSIGNMENT.md`. Plan: `../PLAN.md`. Research: `../research/01-03`.

## Run

```bash
npm install
npm test            # vitest: loop guards + eval scenarios on the mock model (works without data or keys)
npm run eval        # scenario table (PROVIDER=mock by default)
npm run serve       # http://localhost:3000 chat page
npm run chat        # terminal chat
npm run typecheck
```

Real model: `cp .env.example .env`, add a key, set `PROVIDER=gemini` (or `groq`). `.env` is git-ignored.
Needs Node 22.5+ (built-in `node:sqlite`; developed on Node 24) and the system `unzip` (fetch scripts only).

## Data

`data/snapshot.sqlite` is built once by the fetch scripts (slow hosts, 40-100 KB/s) and read at runtime
(read-only). Without it, tools fall back to `data/fixtures/airports.json` (10 airports) so tests still run.

```bash
npm run data:small   # OurAirports, FAA enplanements CY2019-25, FAA TAF, BTS Socrata monthly  (~2 min)
npm run data:t100    # BTS T-100 segment, domestic GEE + international FJE, 2024/2025/2019    (~10 min)
npm run data:otp     # BTS On-Time Performance, last 12 published months                     (~1-2 h)
npm run data:check   # source list + sanity numbers vs research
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

## Folder map

```
src/
  agent/agent.ts        tool loop (zod-validated inputs, parallel calls, step limit, trace)      DONE
  agent/tools.ts        defineTool, ToolError, SourceRef                                         DONE
  agent/audit.ts        tool-call trace (UI "reasoning trace", evals)                            DONE
  agent/index.ts        createAirportAgent(provider)                                             DONE
  agent/prompt.ts       system prompt                                                            TODO (placeholder)
  agent/numberGuard.ts  invented-number check + one retry                                        TODO
  tools/lookupAirport.ts  the one working tool (code/name/city -> facts + enplanements)          DONE
  tools/airportTools.ts   planned tools list + registry                                          TODO
  scoring/score.ts      terminal-expansion score (types + spec + 2 known bugs in the sketch)    TODO
  scoring/congestion.ts LAX vs SNA                                                               TODO
  scoring/longHaul.ts   Anchorage long-haul share                                                TODO
  data/db.ts            snapshot / fixture access                                                DONE
  llm/provider.ts       provider-neutral interface                                               DONE
  llm/mock.ts           offline rule-based model                                                 DONE (extend per tool)
  llm/gemini.ts         native Gemini adapter (primary)                                          TODO (stub + verified facts)
  llm/openaiCompat.ts   Groq / OpenRouter / Gemini-compat adapter                                TODO (stub + presets)
  llm/fallback.ts       provider chain on 429/5xx                                                TODO (optional)
  evals/                scenario runner + scenarios                                              DONE (add the 4 questions)
  server.ts, cli.ts     HTTP API (/api/chat, /api/trace, /api/sources, /health) + terminal chat  DONE (SSE TODO)
public/index.html       chat page + tool trace panel                                             DONE (trace/table/chart/mic TODO)
scripts/fetch/          ETL: lib, airports, enplanements, taf, socrata, t100, otp, check        DONE
test/                   agent.test.ts (passing), scoring.test.ts (it.todo list)
```

## TODO Saturday (order: one real model round trip first)

1. `llm/openaiCompat.ts` (Groq first: one adapter = 3 providers), then `llm/gemini.ts`. Run one real round trip.
2. `scoring/longHaul.ts`, `scoring/congestion.ts`, `scoring/score.ts` + their tests (`test/scoring.test.ts`).
3. Tools in `tools/airportTools.ts` (each returns `sources`), curated seed file for caps/curfews/recent projects.
4. `agent/prompt.ts` (answer -> evidence -> why -> assumptions & limits -> sources), `agent/numberGuard.ts`.
5. Evals for the 4 assignment questions + follow-up + out-of-scope; run on the real model.
6. UI: trace `<details>`, score table from JSON, optional chart, mic (Web Speech API). Then SSE if time.
7. Design doc (`../DESIGN.md`): scoring methodology, trade-offs, assumptions, what's next (voice via Gemini Live, Cloud Run).
8. Deploy (Render free) or run locally for the call; warm it 5 minutes before.
