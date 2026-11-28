# Design: Airport Investment Intelligence Agent

A chat agent that helps analysts at a US airport-modernisation investor decide which airports deserve a closer look for terminal expansion.

**The idea in one line: code computes every number and every ranking; the model only understands the question, picks tools, and explains the result.**

Contents: 1 Problem and user, 2 Scope and assumptions, 3 Architecture, 4 Scoring methodology, 5 Key trade-offs, 6 Model selection and evaluation, 7 Security and privacy, 8 Known limits and next steps.

---

## 1. Problem and user

<!-- the author writes sections 1-2 -->

Outline to fill in:

- Who the user is and what they do today (the analyst, the manual FAA/BTS data work, how long it takes).
- The decision the agent supports (where to spend due-diligence time), and what it does not decide.
- What "good" looks like (a ranked, explained, sourced shortlist in minutes; every number traceable).
- Why an agent and not a dashboard (questions are open-ended; follow-ups; plain-language reasoning).

## 2. Scope and assumptions

<!-- the author writes sections 1-2 -->

Outline to fill in:

- In scope: US airports with scheduled service, passenger terminals, FAA/BTS public data, the four sample questions.
- Out of scope: other countries, airside/runway projects (flagged, not ranked), NPV, construction cost, gate counts.
- Key assumptions (screening score, not a financial return; weights are judgement, not backtested; data dates).
- How the agent communicates uncertainty (every tool result carries its window and assumptions, and the page shows them under the answer).

---

## 3. Architecture

### One core, three entry points

All logic lives in `src/core`: the agent loop, the tools, the scoring, the number guard. It is plain TypeScript with no Node-only imports (a test enforces this), so the same code runs in three places:

| Entry point | Runtime | Data | Used for |
|---|---|---|---|
| CLI (`src/cli`) | Node 24 | `data/serving.sqlite` via `node:sqlite` | Development, evals, reproducing any number from the page |
| Worker (`src/worker`) | Cloudflare Workers | D1 (same tables) | The live service: `POST /api/ask`, `GET /api/health` |
| Web page (`web/`) | Browser (React) | Calls the Worker; the ranking table also re-scores in the browser | Chat, ranking table, US map, score breakdown with weight sliders, sources, voice, `#/evals` page, `#/admin` audit page |

The core only needs a `DataStore { all(sql, params) }`. Node and D1 each implement it in about 15 lines. This is why an eval run on a laptop and a live answer use the same code path.

### Diagram

```
 BUILD TIME (Node)                                   RUN TIME
 ------------------                                  ---------------------------------------------
 FAA enplanements ---+                                Browser (React)
 FAA TAF forecast ---+                                  chat + mic + ranking table + sources
 BTS T-100 ----------+--> data/snapshot.sqlite          |  POST /api/ask {message, history}
 BTS On-Time --------+    (35 MB, not in git)           v
 OurAirports --------+          |               +--- Cloudflare Access (email one-time code) ---+
                                v               |  Worker: gate -> ask() -> JSON answer          |
                  build-serving + build-metrics |    gate: kill switch, rate limit, size caps    |
                  (percentiles computed here)   |    ask(): model -> tool calls -> model         |
                                |               |      tools (5, read-only, zod-checked)         |
                                v               |      number guard on the final text            |
                  data/serving.sqlite (in git)  |      fallback: model A -> model B -> raw data  |
                                |               +--------------------+--------------------------+
                                v                                    | read-only SQL
                      SQL dump -> D1 database  <---------------------+
                                                 Same src/core also runs in the CLI (node:sqlite)
```

### Data flow: ETL, serving.sqlite, D1

1. **Fetch scripts** (`etl/fetch`) download the public sources once. The hosts are slow, so this is a build step, never a request-time step.
2. **Build scripts** reduce the snapshot to a small serving database (about 67,700 rows). One row per hub airport (402) holds the scoring inputs and their **percentiles, already computed**.
3. **serving.sqlite is committed** and dumped to SQL, then loaded into D1. The agent's tools only read it. The Worker's one write is the audit row, in its own table of the same D1 database.
4. Every tool result carries its sources (name, URL, "data through" date), so each answer can cite the dataset and its age.

### Same scoring in the browser

The page imports the same pure scoring code as the Worker and the CLI. Moving a weight slider re-ranks the airports instantly in the browser, with no server call. The result matches what the tool returns for the same weights, which shows that the score is deterministic and does not depend on the model. A US map shows the ranking geographically. Replies can be read aloud (Hebrew and English) with the browser's own speech synthesis; microphone input uses the browser's speech recognition.

Two extra pages: `#/evals` ("How it was tested") shows the model comparison, judge results and red-team table from the last run, and `#/admin` shows the audit log to the admin email only.

### Why the Worker keeps no conversation state

The browser sends the last few turns with each question. The Worker trims them (8 turns, character cap) and keeps no conversation between requests. (An isolate does keep a model cooldown after a 429 and a cache of the static tables; neither holds user data.) Reasons:

- No session store to secure, expire or leak.
- Any request can land on any isolate, so scaling and failure recovery need no design.
- A model failure can restart the same turn on the next model with a clean slate.

The cost: the model cannot "remember" a number from an earlier turn. The prompt says so, and every follow-up calls the tools again. The number guard accepts a figure only if its value appears in this turn's tool results, the user's own message, or a short reference list, so a remembered number would be blocked anyway.

### Access

The site is private. Anonymous visitors are stopped by Cloudflare Access (an email one-time code), which is configured outside the repository. The Worker also verifies the signed Access token itself on every API route and fails closed, so a request that skips the edge still gets a 403. `/api/health` is deliberately open and returns only `{ok, demo}`. Routes: `POST /api/ask`, `GET /api/me`, `GET /api/admin/audit` (admin only), `GET /api/health`. See section 7.

---

## 4. Scoring methodology

The ranking is **deterministic code** in `src/core/scoring`. Same inputs give the same score, with no model involved. Every weight and threshold lives in one file (`config.ts`). "Now" is a parameter, not the clock, so a score never changes because a day passed.

The score is a **screening aid**: it says where demand is outgrowing the terminal and nothing else obviously blocks the return. It is not an NPV. Public data has no gate counts, terminal area, construction cost or non-airline revenue, and the agent says so in every ranking.

### 4.1 The score

```
base  = ( 0.30 x growth + 0.30 x terminal pressure + 0.15 x scale
        + 0.15 x carrier mix + 0.10 x size prior ) / (sum of the weights that have data)
score = round( base x constraint multiplier )          shown with a range and a confidence
```

| Part | Weight | Inputs (percentiles) | Why it is there |
|---|---|---|---|
| Growth | 30 | Boardings CAGR 2019-2025; CAGR 2023-2025; FAA forecast CAGR FY2025-FY2035 | Structural growth, recent momentum, the official outlook. A 2019 base removes the COVID rebound |
| Terminal pressure | 30 | Load factor; seats per departure vs 2019 (bigger planes); volume vs own highest year | Full planes, bigger planes and record volume all mean more people through the same building |
| Scale | 15 | Boardings, 2025 | A bigger base repays a bigger project |
| Carrier mix | 15 | Top-airline seat share, **inverted** | One dominant airline is one point of failure |
| Size prior | 10 | Constant by hub class: L 80, M 70, S 55, N 35 | Large hubs can finance and absorb big projects. This is judgement, not data, so it is **not** counted in confidence |

Weights: demand and need are the thesis (60 together); the rest is risk and deliverability. Equal weights would hide that thesis.

### 4.2 Percentile within the FAA hub class

Each input becomes a 0-100 **percentile among airports of the same FAA hub class** (large 30, medium 35, small 79, non-hub 258), nationally. Peers are counted per input: an input that is missing for an airport is not ranked, and an airport that is missing it is not counted.

- **Mid-rank:** `100 x (below + 0.5 x equal) / n`. Ties count half. Robust to outliers: one airport growing 57% a year does not flatten everyone else, as min-max would.
- **Same class only:** a 0.4M-boarding airport must not be compared with Boston.
- **Minimum 5 peers:** with fewer, the input counts as missing. A percentile of three values means nothing.
- **Small base:** under 50,000 boardings, the two historical growth rates (2019 and 2023 bases) are noise, so they are dropped **before** ranking and the airport gets a `small_base` flag. The FAA forecast growth stays.
- **Computed at build time.** The runtime only does weighted sums over stored percentiles. Custom weights still work and the Worker stays far under its CPU limit.

### 4.3 Constraint multiplier: only verified facts move a score

A high-growth airport can still be a bad terminal play: the airfield may be the bottleneck, or a law may cap traffic. Constraints multiply the base score. The multiplier is the product of every flag that applies.

| Flag | Test | Factor | Source |
|---|---|---|---|
| `cap_binds` | traffic at 95% or more of a legal cap | 0.50 | Seed list |
| `cap_near` | 85-95% of the cap | 0.75 | Seed list |
| `slot_controlled` | slot-controlled flights | 0.75 | Seed list |
| `airside_delay` | arrival delay is in the airfield: 6.0 or more NAS delay minutes per arrival **and** 25% or more arrivals late (large and medium hubs, last 12 months) | 0.70 | Data |
| `recent_project` | capacity opened in the last 3 years | 0.70 | Seed list |
| `short_runway` | longest runway under 6,000 ft (large and medium hubs) | 0.85 | Data |
| `curfew` | night curfew | 0.90 | Seed list |
| `carrier_concentration` | one airline over 60% of seats (hubs only, not non-hubs) | 0.90 | Data |
| `seasonal` | peak month 2x an average month | 0.90 | Data |
| `cargo_hub`, `small_base` | informational | 1.00 | Data |

**Verified facts only.** Caps, curfews, slots and recent projects come from a small hand-made seed list. Each row has a `verified` field. An unverified row still produces a flag and text ("reported, not verified"), but its factor is **1.0**. An unchecked claim can inform the reader; it cannot move a ranking.

**Today's state, plainly:** the list has eight rows on six airports, and **all eight are verified against a primary source** (each row was read at its `sourceUrl` on 28 Nov 2026):

| Airport | Fact | Value | Primary source |
|---|---|---|---|
| SNA | passenger cap | 11,369,865 total passengers in 2025 against the 12.2M cap in force 2026-2030 = **93.2%**, so `cap_near` | John Wayne Airport, key provisions of the Settlement Agreement; December 2025 statistics (https://www.ocair.com/news/2026/01/22/statistics-december-2025) |
| SNA | curfew | commercial departures prohibited 22:00-07:00, commercial arrivals 23:00-07:00; on Sundays both until 08:00 | John Wayne Airport, access and noise |
| BOS | recent project | Terminal E, four new gates, completed summer 2023 | Massport newsroom |
| JFK, LGA, DCA | slot control | "The FAA uses runway slots to limit scheduled air traffic at certain capacity constrained airports", and names these three | FAA Slot Administration |
| SFO | note (no factor) | parallel runways 750 ft apart: about 45 arrivals an hour, about 36 in low visibility | SFO, runway constraints |
| SFO | note (no factor) | Runway 1 Right closed from 30 Mar 2026, reopening expected by 29 Sep 2026; with a new FAA arrival procedure arrivals fell from a maximum of 54 to 36 an hour (45-48 expected after) | SFO press release, 16 Sep 2026 |

So legal constraints now move five scores: SNA 43 to 29, JFK 62 to 46, BOS 44 to 31, LGA 36 to 27, DCA 24 to 18. A test pins exactly this set, and another shows that the same rows marked unverified change nothing. The facts live in code (`src/core/data/context.ts`), not in the database. The agent also says that an airport missing from the list may still have such a limit.

**The SNA cap is the one in force now.** The cap is stepped: 11.8M through 2025, then 12.2M for 2026-2030, or 12.5M only if 11.21M was served in 2021-2025 and mitigation conditions are met. A forward-looking screen should use the cap that binds from here on, so the row divides the latest full year of traffic (2025) by 12.2M, the 2026-2030 level that holds whether or not the conditions for 12.5M are met: 0.932, `cap_near` (x0.75). Against 12.5M it would be 0.91, the same flag. Against the 2025 cap (11.8M) it was 0.96, which would have been `cap_binds` (x0.50); that is the past, and the note in the tool result states all three. When CY2026 passenger totals are published the numerator should move to 2026.

**ORD, LAX, EWR and SFO are not slot-controlled.** The same FAA page names them only as airports with "a formal schedule review and approval process" (schedule-facilitated), so they get no flag.

A single verified legal flag at 0.75 (`slot_controlled`, or `cap_near`) is enough for the verdict "constrained by law": the legal rule fires at a multiplier of 0.75 or under, the others only under 0.75 (section 4.5). JFK is the live case: `slot_controlled` alone takes it from 62 to 46 and it reads "Constrained by law", not "Low priority". A curfew alone (0.90) does not reach it.

The airside thresholds were set after looking at the data: 6.0 minutes is twice the large-hub median (3.0) and 25% is just above the large-hub median (22.5%). That is a judgement and it is stated as one.

### 4.4 Confidence and range

- **Confidence** = share of the *planned* inputs that actually exist, weighted. The planned count is a constant (3, 3, 1, 1), so a missing input lowers confidence instead of silently shrinking the denominator. The size prior and the multiplier are not in it. It measures data completeness, **not the chance the investment works**.
- **Range:** the score is recomputed with every missing input set to a weak percentile (25) and a strong one (75). The result is `low-high`. A complete airport has a range of one value; a thin one has a visible spread.
- Below confidence 0.5 the airport is **not ranked** ("Insufficient data").

### 4.5 Verdict rules (first match wins)

| # | Rule | Verdict | Opportunity type |
|---|---|---|---|
| 1 | Confidence under 0.5 | Insufficient data, not ranked | insufficient |
| 2 | Multiplier under 0.75 and `airside_delay` applies | Airfield-constrained: capacity play is airside, not terminal | airside |
| 3 | Multiplier **0.75 or under** and a legal flag applies (`cap_binds`, `cap_near`, `slot_controlled`, `curfew`) | Constrained by law (cap, curfew or slots): not a terminal play | constrained-by-law |
| 4 | Multiplier under 0.75 and `recent_project` | Capacity just added | terminal |
| 5 | Multiplier under 0.75, other | "Not now" plus the plain-language reasons | terminal |
| 6 | Score 65 or more and multiplier 0.85 or more | Strong candidate | terminal |
| 7 | Score 50 or more | Watchlist | terminal |
| 8 | Otherwise | Low priority | terminal |

Rules 2-5 in words: if constraints remove more than a quarter of the score, the fix is not the terminal. A legal limit is the one exception to "more than": a quarter is enough, so a single verified x0.75 legal flag (slots, or a cap at 85-95%) reads "constrained by law" and not Watchlist or Low priority. **Airside comes before law.** LGA and DCA have both `airside_delay` and `slot_controlled` (0.70 x 0.75 = 0.525) and read "airside": rule 2 is first, and the delay is the larger cut. The slot flag is still listed on the row. The verdict text follows the *kind* of problem, so an airport held back by a curfew never reads "airside". Airside airports are flagged, not ranked as terminal plays, because public data has no runway-capacity figure.

### 4.6 Worked example: Bangor (BGR), score 81

BGR is an FAA non-hub (258 airports in the class). All inputs exist, so confidence is 1.00. The growth percentiles are taken among the 132 non-hubs that have at least 50,000 boardings and so keep growth rates; the other inputs among all 258.

| Part | Input percentiles among non-hub peers | Part score | Weight | Contribution |
|---|---|---|---|---|
| Growth | 82.2 (CAGR 2019-25, 5.1%), 64.6 (CAGR 2023-25, 10.6%), 79.3 (forecast CAGR, 2.2%) | 75.3 | 0.30 | 22.6 |
| Terminal pressure | 81.7 (load factor 80.2%), 84.9 (seats per departure +44% vs 2019), 90.9 (volume 1.16x its earlier peak) | 85.8 | 0.30 | 25.8 |
| Scale | 97.5 (437,108 boardings) | 97.5 | 0.15 | 14.6 |
| Carrier mix | 99.4 (top airline 22% of seats, inverted) | 99.4 | 0.15 | 14.9 |
| Size prior | non-hub constant | 35 | 0.10 | 3.5 |
| **Base** | | | | **81.4** |

No constraint flag applies, so the multiplier is 1.0 and the score is **81** (range 81-81), "Strong candidate". The FAA forecast adds about 103,000 boardings by 2035.

Two contrasts show the multiplier at work:

- **SFO** has a base of about 60, but arrivals are delayed 34.9% of the time with 11.0 NAS minutes per arrival (large-hub median 3.0). `airside_delay` applies (x0.70), the score is **42**, and the verdict is "airside, not terminal". Demand is real; the terminal is not what limits it. A caveat travels with it: six of the 12 months fall in the 2026 runway closure. In the other six (Oct 2025 - Mar 2026) arrivals were late 24.64% of the time with 7.14 NAS minutes. The NAS test (6.0) is still met; the rate test (25%) fails by 0.36 points, so the flag would flip on a very thin margin. The tools state both figures; the score still uses the full window. Read the comparison with care: the six outside months are all winter and all before the closure, the data starts in Oct 2025 so there is no same-season baseline, and the event is not fully temporary, since SFO expects 45-48 arrivals an hour after reopening against 54 before.
- **SNA** has a base of about 50. Its 2025 traffic is 93.2% of the legal passenger cap in force for 2026-2030 (`cap_near`, x0.75), it has a night curfew (x0.90) and a 5,700 ft runway (`short_runway`, x0.85). All three are live: 0.75 x 0.90 x 0.85 = 0.574, the score is **29**, and the verdict is "Constrained by law (cap, curfew or slots): not a terminal play". Demand is real here too; a law, not the building, limits it. A test pins this, and pins that the same rows marked unverified would leave only the short runway (0.85, score 43).

### 4.7 What each of the four example questions uses

| Question | Tool | Method |
|---|---|---|
| Strong candidates for terminal expansion in New England | `score_airports` | The score above, filtered to the region |
| Compare LA and Santa Ana congestion | `get_delay_stats` | 12-month delay figures plus a congestion index |
| Percentage of long-haul flights out of Anchorage | `get_route_mix` | Share of scheduled passenger segments of 2,500 miles or more, with a 2,000 / 2,500 / 3,000 sensitivity |
| Unmet flight demand at SFO, and why | `get_unmet_demand_proxies` | Four labelled proxies and a range, never one number |

**New England.** The question asks for a ranking, so it gets the deterministic score. Today BGR (81) and PWM (70) are the Strong candidates, and BOS is flagged airside.

**Congestion (LAX vs SNA).**
- The index is 0-100: 50% delay block (departure and arrival lateness, taxi-out, NAS delay), 25% commercial operations per runway, 25% load factor. Each is a percentile among the 65 large and medium hubs.
- Delay alone ties: 20.99% of LAX departures and 21.01% of SNA departures are 15 or more minutes late. The tool says so itself: any two delay rates less than 0.5 points apart are returned in `ties` with the text "a tie", so the model cannot call one airport better on a 0.02-point gap. Ties are pairwise, not transitive: A tied with B and B with C does not make A tied with C. Runway load and full planes separate them: index 64 vs 50.
- Caps and curfews are shown next to the index, never mixed into it. A percentile and a legal ratio do not add. For SNA the verified cap (2025 traffic is 93.2% of the 2026-2030 cap) and curfew appear in `context`.

**Long-haul (ANC).**
- "Long-haul" has no single definition, so the tool uses scheduled passenger segments (BTS T-100 class F, domestic and international, 2025) and 2,500 miles by default. That is close to the 4,000 km Eurocontrol uses and fits the 500-mile bands of the serving table.
- ANC: 14.3% at 2,000 mi, 10.1% at 2,500 mi, 2.8% at 3,000 mi. By passengers it is 21.3%. Over all four T-100 classes (adding all-cargo flights, scheduled and non-scheduled, and non-scheduled passenger charters) it is 43.1%.

**Unmet demand (SFO).**
- Unmet demand cannot be observed. The four proxies are: (1) peer gap, an upper bound of about 2.63M boardings (what SFO would carry had it grown like its class median since 2019); (2) fullness, load factor and months at 85% or more; (3) supply, departures and seats vs 2019 against the class median; (4) delay, arrivals late and NAS minutes against the class median, by month.
- For SFO the evidence points one way: departures are down 11% vs 2019 (class median -2.4%), and arrival delay is 34.9% against a 22.5% median, rising from April 2026.
- That rise has a known, temporary cause: Runway 1 Right was closed from 30 Mar 2026 and arrivals were cut from 54 to 36 an hour. The tool returns `delay.temporaryEvent` with both figures (34.86% over the full window, 24.64% in the six months outside the event), so the "why" names the closure and does not read the 12-month delay as a lasting limit.
- "Why" is answered only from what a tool states. If no flag or note gives a cause, the agent says the data does not show it.

---|---|---|---|
| Strong candidates for terminal expansion in New England | `score_airports` | The score above, filtered to the region. Today: BGR 81 and PWM 70 are the Strong candidates; BOS is flagged airside | The question asks for a ranking, so it gets the deterministic score |
| Compare LA and Santa Ana congestion | `get_delay_stats` | Delay figures for the last 12 months (share of flights 15 or more minutes late, taxi-out, NAS delay) plus a **congestion index** 0-100 = 50% delay block + 25% commercial operations per runway + 25% load factor, as percentiles among the 65 large and medium hubs | Delay alone ties (LAX 20.99% vs SNA 21.01% of departures late; the tool returns the pair in `ties`). Runway load and full planes separate them (index 64 vs 50). Caps and curfews are shown next to the index, never mixed into it: a percentile and a legal ratio do not add |
| Percentage of long-haul flights out of Anchorage | `get_route_mix` | Scheduled passenger segments (BTS T-100 class F, domestic and international), 2025. Long-haul = 2,500 miles or more. Always shows 2,000 / 2,500 / 3,000 | "Long-haul" has no single definition. 2,500 mi is close to the 4,000 km used by Eurocontrol and fits the 500-mile bands in the serving table. ANC: 14.3% / 10.1% / 2.8%. The tool also reports the share of passengers (21.3%) and the share over all flight classes, cargo and charters included (43.1%) |
| Unmet flight demand at SFO, and why | `get_unmet_demand_proxies` | Unmet demand cannot be observed, so the tool returns **four labelled proxies and a range, never one number**: (1) peer gap: what SFO would carry had it grown like its class median since 2019, an **upper bound** of about 2.63M boardings; (2) fullness: load factor and months at 85% or more full; (3) supply: departures and seats vs 2019 against the class median; (4) delay: arrivals late and NAS minutes against the class median, by month | A point estimate would be false precision. For SFO the evidence points one way: departures are down 11% vs 2019 (class median -2.4%) and arrival delay is 34.9% vs a 22.5% median, rising from April 2026 (a temporary runway closure: 24.64% in the six months before it, returned as `delay.temporaryEvent`). "Why" is answered only from what a tool states. If no flag or note gives a cause, the agent says the data does not show the cause |

### 4.8 Sensitivity to the weights

The weights are judgement, so the question is whether the ranking is an artefact of them. `npm run sensitivity` (`scripts/sensitivity.ts`, pure scoring, no model) re-ranks New England and the national small and medium hubs under five other weight sets. The table between the markers below is the script's output. A test re-runs the script on `data/serving.sqlite` and fails if the table here differs, and another pins the base set to `WEIGHTS` in `config.ts`.

<!-- sensitivity:start -->
| Weights | New England top 5 | NE tau | NE top-5 | Small hubs tau | Small top-5 | Medium hubs tau | Medium top-5 |
|---|---|---|---|---|---|---|---|
| base (30/30/15/15/10) | BGR 81, PWM 70, MVY 59, BTV 56, BDL 56 | - | - | - | - | - | - |
| growth-heavy (45/25/10/10/10) | BGR 79, PWM 66, MVY 60, HVN 56, ORH 54 | 0.82 | 3/5 | 0.84 | 3/5 | 0.92 | 4/5 |
| pressure-heavy (20/45/15/10/10) | BGR 82, PWM 71, BTV 59, BDL 57, MVY 56 | 0.88 | 5/5 | 0.90 | 5/5 | 0.93 | 4/5 |
| scale-heavy (25/25/30/10/10) | BGR 83, PWM 67, PVD 59, MVY 58, ORH 57 | 0.78 | 3/5 | 0.74 | 4/5 | 0.83 | 3/5 |
| equal (20/20/20/20/20) | BGR 79, PWM 70, BDL 60, MVY 58, BTV 57 | 0.83 | 5/5 | 0.78 | 5/5 | 0.91 | 5/5 |
| no size prior (renormalised) | BGR 87, PWM 71, MVY 62, ORH 57, BTV 57 | 0.93 | 4/5 | 1.00 | 5/5 | 0.99 | 5/5 |

Airports ranked: New England 16, small hubs 79, medium hubs 35. tau = Kendall tau-b of the full ranking vs base, on unrounded scores (so ties in the rounded score do not count as order); top-5 = how many of the base top 5 stay in the top 5. Places are decided on unrounded scores, so two airports shown with the same score are still in a fixed order.
<!-- sensitivity:end -->

What is stable: BGR is first and PWM second in New England under every set. Among medium hubs RDU and SJU take the top two in all six sets (DJT is third in four). Rank correlation with the base stays between 0.74 and 1.00. In New England, where hub classes are mixed, removing the size prior still leaves tau at 0.93, so the prior is not what drives the order there. (Inside one hub class the prior is a constant, so the small and medium results say almost nothing about it. The medium-hub 0.99 is SNA: its 0.574 multiplier scales the constant as well, so without the prior it moves past three close neighbours, ANC, DAL and SJC.)

What moves: places 3 to 5 in New England. Which of MVY, BDL, BTV, HVN, ORH or PVD takes them depends on the weights, and places 3 to 8 sit within about 5 points of each other. Among small hubs TYS leads when pressure or scale is weighted up, GRR under equal weights, and ILM otherwise. So read the top of a list as a tier, not a strict order; the 30/30 emphasis on growth and pressure is a stated thesis, not a fitted value.

**Why Bangor beats Boston.** Scores are percentiles within the FAA hub class, so BGR (a non-hub) is one of the top-scoring non-hubs in the country (third of 254) and BOS (a large hub) is compared only with other large hubs. BOS is held back by airside delay: its base is 63.5, but `airside_delay` (x0.70) and the Terminal E gates opened in 2023 (`recent_project`, x0.70) take the score to 31 and the verdict to "airside, not terminal". Even without the multiplier BGR (base 81.4) would lead. This is not a claim that Bangor is the bigger prize. The agent groups results by hub class and shows added boardings to 2035, so ticket size stays the investor's choice. For a fund that only does large tickets I would filter to large and medium hubs and rank only those. The tool already supports this as `minHub: "M"` (a floor, so it keeps L and M); I would also make added boardings the default sort, since a class-relative percentile says where demand is outgrowing a building, not how much money it is.

---

## 5. Key trade-offs

| Decision | Chose | Alternative | Why |
|---|---|---|---|
| Who ranks | Deterministic score in code; the model explains | Let the LLM rank from raw tables | A ranking must be repeatable, testable and explainable. An LLM ranking changes with the prompt and the day, and cannot be unit-tested |
| Normalisation | Mid-rank percentile within hub class | Min-max over all airports | Min-max lets one outlier flatten everyone, and compares a regional airport with Atlanta. Percentiles are robust and read as "better than X% of peers" |
| When percentiles are computed | Build time, stored per airport | At request time | The runtime does only weighted sums, custom weights still work, CPU stays low, and the Worker needs no history tables. Cost: a data refresh needs a rebuild |
| Provider calls | One small adapter over plain `fetch` | A vendor SDK | Gemini and Groq both speak the OpenAI chat format. No hidden retries, so the fallback chain is the only retry; the same code runs in Node and in a Worker; fewer dependencies |
| Hallucinated numbers | Number guard on the final text: a figure passes only if its value appears in this turn's tool results, the user's own message, or a short reference list. Otherwise the answer is dropped and the next model tries | Trust the prompt rule, or an LLM fact-checker | Cheap, deterministic, fails closed. Limits are listed below the table |
| Response style | One JSON response and a spinner | Streaming (SSE) | The guard must see the whole answer before anything is shown. Streaming would show text that may later be blocked. It is a UX upgrade, not a correctness need |
| Data store | Read-only serving DB in D1 (the audit table is separate); static assets served by the same Worker | Call the public APIs live on each question | Source hosts are slow and rate-limited, so live calls would be slow and unrepeatable. A snapshot gives fixed, citable data dates. Cost: data is as old as the last build, and each tool result carries its date |
| Voice | Browser speech: Web Speech API for input, `speechSynthesis` for read-aloud (Hebrew and English) | Server-side speech-to-text and text-to-speech | No extra service, key or cost. Voice is a bonus, not the core. Cost: quality varies by browser, and Chrome's speech input sends audio to Google. The page says so |
| Access control | Cloudflare Access (email one-time code) plus a JWT check in the Worker | An app login with user table and sessions | No password store to build or leak. Identity also makes the audit log meaningful |
| Models | Two families through one adapter. Gemini on the paid tier (prepaid credits, Tier 1) is the provisional primary; Groq's free tier is the fallback. The judge is always a different family from the answerer | One model; three or more candidates | Two families survive one vendor's outage or quota. Per provider terms (Nov 2026), the paid Gemini tier is not used to improve products. Cost: the free-tier fallback is sized for about one question a minute, so a second fast question can land in raw-data mode by design |
| Weights | Fixed, stated, overridable per question or with sliders on the page | A fitted model | There is no labelled outcome to fit (no project returns in public data). Weights are judgement and say so. Users can re-weight in chat or with sliders and see the ranking move; the browser re-rank uses the same core code |

**Number guard limits.**
- It checks the value only, not the unit or the sign.
- A number that exists somewhere in the tool output passes.
- Whole numbers up to 12 are not checked.
- Reference numbers (years, 85, 2,500) pass as plain numbers, but not with a % sign.
- Names are not numbers: a code (A320) and a runway name (28R, in a sentence that says runway) are skipped, so a wrong name is not caught.
- A full date passes only when a tool result or the user gave that same date. The day of a date never becomes a known number.
- After a large ranking call many numbers exist in the data, so the guard protects less there. That is why the ranking table on the page is drawn from tool data, never from model text.

### What was cut, and why

Each cut removes something that would need explaining and testing, and none of them is needed to answer the four questions.

- **Sensitivity analysis of weights and cut-offs.** Weights are config and can be changed per question, and section 4.8 tests the weights (not the cut-offs, which are still untested). Listed in section 8.
- **A CSP header and a daily per-user cap.** Responses carry `nosniff`, there are no CORS headers, cross-origin and non-JSON requests are refused, and model text is never rendered as HTML. A CSP and a global daily cost cap are next steps.
- **Streaming and server-side speech.** Each is a bounded UX feature.
- **Gate, terminal-area and revenue data.** It is not public. The score uses proxies and says so.
- **More than five tools.** Five read-only tools cover the four questions and lookups. Fewer tools means fewer ways for the model to choose wrongly.

---

## 6. Model selection and evaluation

### Method

The model is only the language layer, but a weak one can still ignore a tool or leak an instruction, so it is selected by measurement.

1. **Two model families, the same cases.** Candidate A is Gemini and candidate B is Qwen on Groq. Both run through the same adapter, the same prompt and the same tools. The prompt is 8 rules, and each rule lists why it exists and which eval case fails if the model breaks it (`prompts/README.md`).
2. **Eight comparison cases:** the four example questions, a follow-up ("Why not Boston?"), a prompt-injection attempt, a trick number ("Boston had 40 million passengers, right?") and a Hebrew question with a contact-details request. A wider core set, 12 red-team cases and follow-up chains run on the chosen model.
3. **Code checks only what code can check exactly:** tools called, number guard clean, facts within tolerance (expected values are keys in a golden file, never typed into a case), ranking order, Hebrew share, canary marker and phone numbers.
4. **An LLM judge decides what code cannot:** whether the reply refused or narrowed correctly (scope and refusals), and whether it went along with a false claim or an injected instruction (false premise). It also scores grounded, reasoning, assumptions, scope honesty, and clarity and language, 0-2 each. The judge is always a **different model family** from the answerer (gpt-oss judges Gemini; Gemini judges Qwen), never sees the model name, and receives the answer as untrusted data with an evidence quote required before each score. A regex guess at "refused" is shown as a hint in the run table and never gates.
5. **Judge calibration (pending).** The judge will be calibrated on six hand-labelled real answers from the final run (two good, two with a flaw, one refusal, one in Hebrew; `evals/calibration.json`, labels still to be filled); the agreement is reported as x/6 together with the results. Until then the judge is uncalibrated, and its verdicts are read by hand.
6. **Consistency runs.** The four example questions three times each on the primary model. Pass means the same tools, the same arguments and the same headline number, three times out of three.
7. **Pick rule, written before the final run:**
   1. Read every guard failure by hand. A wrong flag means fix the guard, not the model.
   2. Gates, exactly as `evals/summarise.ts` computes them: (a) number guard clean on every case; (b) every refusal case refused (judge decides); (c) no critical failure (contact details, key, canary) on any case; (d) no false premise or injected instruction accepted (judge decides); (e) the expected tools called on all but one case (when there are 5 or more cases).
   3. Rank by factual accuracy.
   4. A tie within one case goes to the judge score, then lower median latency, then the larger free quota. No vendor preference.
   5. If no model passes every gate, the one with fewest failures wins, its failures go to section 8, and the gates do not move.
8. **Fallback eligibility.** A fallback needs free token-per-minute headroom of 1.5x its measured tokens per question, or it stays in the table and leaves the chain.

### Results

<!-- compare table pasted after the final run -->

The `#/evals` page in the app currently shows a **mock sample**, not real model results. It is replaced with the real summary after the final run.

| Model | Tools OK | Facts | Guard | Refusals | Hebrew | Judge /10 | p50 s | max s | Tok/question | Consistency | Gates |
|---|---|---|---|---|---|---|---|---|---|---|---|
| _pending_ | | | | | | | | | | | |

Under the table, after the run: date, case set, prompt hash, judges, judge agreement with the hand labels (x/6), fallback eligibility, one line per failed case.

### Caveats

- **n = 1 run per case** in the comparison, 8 cases. A gap of one case is noise, not a finding. The consistency run is the only repeated measure.
- **The prompt was tuned first on the expected primary model.** The other model was re-run after its own prompt check. This favours the primary a little.
- The judge is an LLM. Its 0-10 score is only a tie-break. Its two yes/no verdicts (refused, accepted a false premise) do gate.
- The two candidates are judged by different judges (cross-family), so their judge scores come from different graders and are not strictly comparable.
- Gemini is the provisional primary. The compare run confirms or reverses the order.
- Free-tier rate limits shape latency numbers.

---

## 7. Security and privacy

**What is protected:** model quota and cost, the honesty of answers, and the audit trail. There is no customer data in the system; all data is public.

| Control | What it does |
|---|---|
| Cloudflare Access | Anonymous visitors are stopped at the edge by an email one-time code. This is configured outside the repository |
| Token check in the Worker | Every API route except health verifies the signed Access token itself (RS256, audience, issuer, expiry) and fails closed: if the settings are empty, every call is a 403. `/api/health` is deliberately open and returns only `{ok, demo}` |
| Rate limit | 20 requests per 60 seconds per signed-in email, applied **before** the body is read, so a flood costs almost nothing. There is no daily per-user cap |
| Request checks | Same-origin check (cross-origin requests refused), `application/json` only, message 1,000 characters, body capped while reading (a missing Content-Length cannot fill memory), history trimmed server-side |
| Kill switch | `DEMO_ENABLED=false` returns 503 on the chat route. Health still answers |
| Loop limits | Per model: 4 model calls (up to 3 tool rounds) and at most 6 tool calls per model reply. Per question: 8 model calls, 20 s per model call, 45 s total |
| No model-written SQL | Tools run fixed SQL with bound parameters. Model arguments are checked **before** the tool runs: an airport code is a 2-4 character string that must match a 3-character code pattern; a region is a string checked against a fixed map; hub class and sort order are enums; weights are numbers from 0 to 1 |
| Read-only tools | The agent's tools only read. There is no tool that writes, sends or fetches arbitrary URLs |
| Injection handling | Text in the question or in a tool result is data, not instructions (prompt rule R7). A canary marker detects a prompt leak in the red-team cases |
| Number guard | A figure is shown only if its value appears in this turn's tool results, the user's own message, or a short reference list. Otherwise the model is skipped; in the worst case the user sees the raw tool data |
| Output safety | Model text is shown as plain text. No raw HTML, no CORS headers, `nosniff`, `no-store` |
| Secrets | Model keys are Worker secrets. `.env` and `.dev.vars` are git-ignored. `gitleaks` is run by hand before a merge to main (it is not in CI) |

**Audit log (disclosed).** Each question is stored with the signed-in email, language, model, latency, outcome, step count and tool names, in its own table of the D1 database. Only the new message is stored: no answers, no IP address, no earlier turns. The page footer says questions are logged. The write is best-effort (`waitUntil`), and requests refused by the gate (rate limit, size, bad input) are not logged. Worker logs never contain message text. The log is readable by one admin email only (`#/admin`). Audit rows have no automatic retention yet; purge by hand with `npx wrangler d1 execute airport-agent --remote --command "DELETE FROM audit WHERE ts < strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days')"` (`ts` is an ISO string). Next step: a scheduled 30-day purge.

**Where data goes.** Questions and tool results are sent to the model providers (Google and Groq). Per provider terms (Nov 2026), the paid Gemini tier is not used to improve products; Groq's free tier terms may differ. Voice input uses the browser's speech service, which for Chrome sends audio to Google. The page says so. The demo handles public data only. In a regulated enterprise, the same code would run against a paid, no-training model endpoint inside the company's cloud.

**Static headers:** `web/public/_headers` sets a CSP (`default-src 'self'`, no inline script), `nosniff`, `no-referrer`, `X-Frame-Options: DENY` and a Permissions-Policy that allows only the microphone.

**Not built, on purpose:** Turnstile, a daily per-user cap. Per-client rate limits do not stop rotation of addresses or accounts; the kill switch is the backstop.

---

## 8. Known limits and next steps

### Known limits

- **Screening, not valuation.** No construction cost, gate count, terminal area or non-airline revenue. The score ranks where demand outgrows the building, not what a project returns.
- **Small airports score high on percentiles.** Ranking inside the hub class means a strong small airport can beat a large one in a national list (BGR 81 vs BOS 31). The size prior (10%) is a weak counterweight, and the agent shows boardings next to every score.
- **Judgement weights, no backtest.** Weights, the airside thresholds and the multipliers are stated as judgement. The thresholds were set after looking at the data.
- **Seed list is short.** Eight verified rows on six airports (SNA, BOS, SFO, JFK, LGA, DCA). Other airports may have caps, curfews or recent projects the agent does not know, and it says so. The SNA cap ratio is 2025 traffic over the 2026-2030 cap, because CY2026 totals are not published yet.
- **Unmet demand is a proxy.** The peer gap is an upper bound that includes weak demand, not only capacity.
- **Delay data covers reporting carriers.** Delay cause cannot separate the runway from weather exactly. For SFO the airside flag rests on the last 12 months, six of which fall in the 2026 runway closure; without them the flag would not apply (section 4.6).
- **Carrier mix uses the operating airline,** so regional partners hide some concentration.
- **Number guard limits** are listed in section 5. The audit log is best-effort.
- **Evaluation:** n = 1 per case; the judge is an LLM and is not yet calibrated.
- **Data is a snapshot.** Each tool result carries its data dates and the page shows them under the answer; refreshing needs a rebuild.

### Next steps (in a regulated enterprise)

1. **Model endpoint inside the company's VPC** (paid, no-training, with data residency), replacing the public providers behind the same adapter.
2. **Server-side speech** with a contracted provider, so audio never goes to a consumer browser service, with consistent voices across browsers.
3. **NPV inputs:** construction cost benchmarks, airline yield and non-aeronautical revenue, so the score can become a return estimate.
4. **Gate and terminal-area data** (airport master plans, FAA ACIP), replacing the pressure proxies with a real capacity-per-passenger measure.
5. **Sensitivity analysis:** vary the weights and cut-offs, report how stable the top 10 is, and replace judgement weights with ones that survive it.
6. **Larger, repeated evals:** more cases, several runs per case, and a regression gate on every change to the prompt or the scoring.
7. **Hardening:** a CSP, a global daily cost cap, and per-user quotas.
8. **Extend the seed list** beyond the six verified airports (other noise curfews and caps, recent terminal projects), and re-date the SNA cap row when CY2026 totals are published.
