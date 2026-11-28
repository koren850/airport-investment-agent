# Design: Airport Investment Intelligence Agent

A chat agent that helps analysts at a US airport-modernisation investor decide which airports deserve a closer look for
terminal expansion.

**The idea in one line: code computes every number and every ranking; the model only understands the question, picks
tools, and explains the result.**

This is the short version. The detail is in five appendices: [scoring](docs/scoring.md), [number
guard](docs/number-guard.md), [evals](docs/evals.md), [security](docs/security.md), [runtime and
operations](docs/operations.md).

Jump to: [4. Scoring methodology](#4-scoring-methodology) · [5. Key trade-offs](#5-key-trade-offs).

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
- How the agent communicates uncertainty (every tool result carries its window and assumptions, and the page shows them
  under the answer).

## 3. Architecture

All logic lives in `src/core`: the agent loop, the tools, the scoring, the number guard. It is plain TypeScript with no
Node-only imports (a test enforces this) and needs only a `DataStore { all(sql, params) }`, so the same code runs in the
**CLI** (Node, `node:sqlite`; development and evals), the **Worker** (Cloudflare, D1; the live service) and the **web
page** (React), and an eval run on a laptop uses the same code path as a live answer.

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

- **Data is built, not fetched live.** The public hosts are slow, so download is a build step. The serving database
  (about 67,700 rows; 402 hub airports with percentiles already computed) is committed, and tools only read it.
- **Same scoring in the browser.** A weight slider re-ranks with no server call and matches the tool's result for the
  same weights: the score does not depend on the model.
- **No conversation state in the Worker.** The browser sends the last few turns, so there is no session store to secure
  or leak. The cost: the model cannot "remember" a number, so every follow-up calls the tools again.

Entry points, routes, limits and deploy steps: [docs/operations.md](docs/operations.md).

## 4. Scoring methodology

The ranking is **deterministic code** in `src/core/scoring`: same inputs, same score, no model involved. Every weight
and threshold lives in one file (`config.ts`), and "now" is a parameter, not the clock, so a score never changes because
a day passed. The score is a **screening aid**, not an NPV: it says where demand is outgrowing the terminal and nothing
else obviously blocks the return. Public data has no gate counts, terminal area, construction cost or non-airline
revenue, and the agent says so in every ranking.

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

Weights: demand and need are the thesis (60 together); the rest is risk and deliverability. Equal weights would hide
that thesis.

### 4.2 Percentile within the FAA hub class

Each input becomes a 0-100 **percentile among airports of the same FAA hub class** (large 30, medium 35, small 79,
non-hub 258), nationally. An airport that is missing an input is neither ranked on it nor counted as a peer.

- **Mid-rank:** `100 x (below + 0.5 x equal) / n`. Ties count half. Robust to outliers: one airport growing 57% a year
  does not flatten everyone else, as min-max would.
- **Same class only:** a 0.4M-boarding airport must not be compared with Boston.
- **Minimum 5 peers:** with fewer, the input counts as missing. A percentile of three values means nothing.
- **Small base:** under 50,000 boardings, the two historical growth rates (2019 and 2023 bases) are noise, so they are
  dropped **before** ranking and the airport gets a `small_base` flag. The FAA forecast growth stays.
- **Computed at build time:** the runtime only does weighted sums over stored percentiles, so custom weights still work
  and the Worker stays far under its CPU limit.

### 4.3 Constraint multiplier: only verified facts move a score

A high-growth airport can still be a bad terminal play: the airfield may be the bottleneck, or a law may cap traffic.
The multiplier is the product of every flag that applies.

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

**Verified facts only.** Caps, curfews, slots and recent projects come from a small hand-made seed list. A row not
marked `verified` still produces a flag and text ("reported, not verified"), but its factor is **1.0**: an unchecked
claim can inform the reader; it cannot move a ranking. Today the list has eight rows on six airports, all verified
against a primary source, and they move five scores: SNA 43 to 29, JFK 62 to 46, BOS 44 to 31, LGA 36 to 27, DCA 24 to
18 (a test pins exactly this set). The airside thresholds are judgement, set after looking at the data. Rows, sources
and thresholds: [docs/scoring.md](docs/scoring.md#seed-list).

### 4.4 Confidence and range

- **Confidence** = share of the *planned* inputs that actually exist, weighted. The planned count is a constant (3, 3,
  1, 1), so a missing input lowers confidence instead of silently shrinking the denominator. The size prior and the
  multiplier are not in it. It measures data completeness, **not the chance the investment works**. Below 0.5 the
  airport is **not ranked** ("Insufficient data").
- **Range:** the score is recomputed with every missing input set to a weak percentile (25) and a strong one (75),
  giving `low-high`. A complete airport has a range of one value; a thin one has a visible spread.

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

Rules 2-5 in words: if constraints remove more than a quarter of the score, the fix is not the terminal. A legal limit
is the one exception to "more than": one verified x0.75 legal flag is enough (JFK reads "Constrained by law", not "Low
priority"). Airside comes before law.

### 4.6 Worked example: Bangor (BGR), score 81

BGR is an FAA non-hub (258 airports in the class). All inputs exist, so confidence is 1.00. The growth percentiles are
taken among the 132-134 non-hubs that keep them (airports under 50,000 boardings drop their historical growth rates);
the other inputs among 254-258.

| Part | Input percentiles among non-hub peers | Part score | Weight | Contribution |
|---|---|---|---|---|
| Growth | 82.2 (CAGR 2019-25, 5.1%), 64.6 (CAGR 2023-25, 10.6%), 79.3 (forecast CAGR, 2.2%) | 75.3 | 0.30 | 22.6 |
| Terminal pressure | 81.7 (load factor 80.2%), 84.9 (seats per departure +44% vs 2019), 90.9 (volume 1.16x its earlier peak) | 85.8 | 0.30 | 25.8 |
| Scale | 97.5 (437,108 boardings) | 97.5 | 0.15 | 14.6 |
| Carrier mix | 99.4 (top airline 22% of seats, inverted) | 99.4 | 0.15 | 14.9 |
| Size prior | non-hub constant | 35 | 0.10 | 3.5 |
| **Base** | | | | **81.4** |

No constraint flag applies, so the multiplier is 1.0 and the score is **81** (range 81-81), "Strong candidate". The FAA
forecast adds about 103,000 boardings by 2035. Two contrasts show the multiplier at work: **SFO** (base about 60,
`airside_delay` x0.70, score **42**, "airside, not terminal") and **SNA** (base about 50; cap, curfew and short runway
0.75 x 0.90 x 0.85 = 0.574; score **29**, "constrained by law"). Demand is real at both; the terminal is not what limits
it ([worked in full](docs/scoring.md#worked-contrasts)).

### 4.7 What each of the four example questions uses

| Question | Tool | Method | Today |
|---|---|---|---|
| Strong candidates for terminal expansion in New England | `score_airports` | The score above, filtered to the region | BGR 81 and PWM 70 are Strong candidates; BOS is flagged airside |
| Compare LA and Santa Ana congestion | `get_delay_stats` | 12-month delay figures plus a congestion index | Delay alone ties (20.99% vs 21.01% of departures late); index 64 vs 50 |
| Percentage of long-haul flights out of Anchorage | `get_route_mix` | Share of scheduled passenger segments of 2,500 miles or more, with a 2,000 / 2,500 / 3,000 sensitivity | 14.3% / 10.1% / 2.8% |
| Unmet flight demand at SFO, and why | `get_unmet_demand_proxies` | Four labelled proxies and a range, never one number | Peer gap: an upper bound of about 2.63M boardings |

Behind the table: a near-tie is returned as a tie, a percentile and a legal ratio are never added, and "why" is answered
only from what a tool states ([method per question](docs/scoring.md#the-four-example-questions)).

### 4.8 Sensitivity to the weights

The weights are judgement, so is the ranking an artefact of them? `npm run sensitivity` (pure scoring, no model)
re-ranks New England and the national small and medium hubs under five other weight sets. The table is the script's
output; a test re-runs it and fails if the table here differs.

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

**Stable:** BGR is first and PWM second in New England under every set, RDU and SJU are the top two medium hubs in all
six, and rank correlation with the base stays between 0.74 and 1.00. **Moves:** places 3 to 5 in New England, which sit
within about 5 points of each other, and the small-hub leader. So read the top of a list as a tier, not a strict order;
the 30/30 emphasis on growth and pressure is a stated thesis, not a fitted value.

**Why Bangor beats Boston.** Scores are percentiles within the hub class. BGR is third of the 254 non-hubs that have a
score (four of the 258 in the class lack the data to be ranked); BOS is compared only with large hubs and is held back
by airside delay and a recent project (base 63.5, score 31). This is not a claim that Bangor is the bigger prize:
results are grouped by hub class and show added boardings to 2035, so ticket size stays the investor's choice, and a
large-ticket fund can rank only large and medium hubs (`minHub: "M"`).

## 5. Key trade-offs

| Decision | Chose | Alternative | Why |
|---|---|---|---|
| Who ranks | Deterministic score in code; the model explains | Let the LLM rank from raw tables | A ranking must be repeatable, testable and explainable. An LLM ranking changes with the prompt and the day, and cannot be unit-tested |
| Normalisation | Mid-rank percentile within hub class | Min-max over all airports | Min-max lets one outlier flatten everyone, and compares a regional airport with Atlanta. Percentiles are robust and read as "better than X% of peers" |
| When percentiles are computed | Build time, stored per airport | At request time | The runtime does only weighted sums, custom weights still work, CPU stays low, and the Worker needs no history tables. Cost: a data refresh needs a rebuild |
| Provider calls | One small adapter over plain `fetch` | A vendor SDK | Gemini and Groq both speak the OpenAI chat format. No hidden retries, so the fallback chain is the only retry; the same code runs in Node and in a Worker; fewer dependencies |
| Hallucinated numbers | Number guard on the final text: a figure passes only if its value appears in this turn's tool results, the user's own message, or a short reference list. Otherwise the answer is dropped and the next model tries | Trust the prompt rule, or an LLM fact-checker | Cheap, deterministic, fails closed. Rules and limits: [docs/number-guard.md](docs/number-guard.md) |
| Response style | One JSON response and a spinner | Streaming (SSE) | The guard must see the whole answer before anything is shown. Streaming would show text that may later be blocked. It is a UX upgrade, not a correctness need |
| Data store | Read-only serving DB in D1 (the audit table is separate); static assets served by the same Worker | Call the public APIs live on each question | Source hosts are slow and rate-limited, so live calls would be slow and unrepeatable. A snapshot gives fixed, citable data dates. Cost: data is as old as the last build, and each tool result carries its date |
| Voice | Browser speech: Web Speech API for input, `speechSynthesis` for read-aloud (Hebrew and English) | Server-side speech-to-text and text-to-speech | No extra service, key or cost. Voice is a bonus, not the core. Cost: quality varies by browser, and Chrome's speech input sends audio to Google. The page says so |
| Access control | Cloudflare Access (email one-time code) plus a JWT check in the Worker | An app login with user table and sessions | No password store to build or leak. Identity also makes the audit log meaningful |
| Models | Two families through one adapter (a third candidate, c = Gemini 3.5 Flash-Lite, is compared but not in the live chain). Gemini on the paid tier (prepaid credits, Tier 1) is the provisional primary; Groq's free tier is the fallback. The judge is always a different family from the answerer | One model; three or more candidates | Two families survive one vendor's outage or quota. Per provider terms (Nov 2026), the paid Gemini tier is not used to improve products. Cost: the free-tier fallback is sized for about one question a minute, so a second fast question can land in raw-data mode by design |
| Weights | Fixed, stated, overridable per question or with sliders on the page | A fitted model | There is no labelled outcome to fit (no project returns in public data). Weights are judgement and say so. Users can re-weight in chat or with sliders and see the ranking move; the browser re-rank uses the same core code |

**What was cut,** because none of it is needed to answer the four questions and each would need explaining and testing:
sensitivity of the cut-offs (4.8 tests the weights; the thresholds and multipliers are untested); a daily per-user cap
and a global daily cost cap; streaming and server-side speech (bounded UX features); gate, terminal-area and revenue
data (not public; the score uses proxies and says so); more than six tools (five read-only data tools cover the four
questions and lookups, `calculate` does the arithmetic the model must not do in its head, and fewer tools means fewer
ways for the model to choose wrongly).

## 6. Model selection and evaluation

The model is only the language layer, but a weak one can still ignore a tool or leak an instruction, so it is selected
by measurement. Full method, file mechanics and commands: [docs/evals.md](docs/evals.md).

1. **Two model families, the same cases.** Gemini (A) and Qwen on Groq (B) run through the same adapter, prompt and
   tools. The prompt is 8 rules; each names the eval case that fails if the model breaks it (`prompts/README.md`).
2. **Eight comparison cases:** the four example questions, a follow-up, a prompt injection, a trick number and a Hebrew
   question. A wider core set and 12 red-team cases run on the chosen model.
3. **Code checks what code can check exactly** (tools called, number guard, facts against a golden file, ranking order).
   **An LLM judge decides the rest:** did the reply refuse correctly, did it accept a false claim or an injected
   instruction. The judge is always a different model family from the answerer and never sees the model name.
4. **Judge calibration is pending:** six hand-labelled real answers from the final run will give an agreement of x/6.
   Until then the judge's verdicts are read by hand.
5. **Pick rule, written before the final run.** Five gates (guard clean, refusals refused, no critical failure, no false
   premise accepted, expected tools called), then rank by factual accuracy. No vendor preference, and the gates do not
   move.

### Results

<!-- compare table pasted after the final run; under it: date, case set, prompt hash, judges,
     judge agreement with the hand labels (x/6), fallback eligibility, one line per failed case -->

The `#/evals` page currently shows a **mock sample**, not real model results; the real summary replaces it after the
final run.

| Model | Tools OK | Facts | Guard | Refusals | Hebrew | Judge /10 | p50 s | max s | Tok/question | Gates |
|---|---|---|---|---|---|---|---|---|---|---|
| _pending_ | | | | | | | | | | |

**Caveats.** n = 1 run per case on 8 cases, so a gap of one case is noise. The prompt was tuned first on the expected
primary model, which favours it a little. Judges are cross-family: a and c (both Gemini) share the gpt-oss judge, b is
judged by Gemini, so b's judge scores are not strictly comparable; the 0-10 score is only a tie-break.

## 7. Security and privacy

**What is protected:** model quota and cost, the honesty of answers, and the audit trail. All data is public; there is
no customer data. Every control is listed in [docs/security.md](docs/security.md).

- **Who gets in.** Cloudflare Access at the edge; the Worker also verifies the signed token itself and fails closed.
- **What a request can cost.** 20 requests a minute per email, checked **before** the body is read; size and loop
  limits; a kill switch.
- **What the model can do.** Five read-only tools running fixed SQL with bound, pre-checked arguments, and `calculate`
  (arithmetic on numbers already in the question or the tool results). Nothing writes or fetches.
- **What the model can say.** Injected text is data, not instructions (rule R7); the number guard drops an answer with
  an unsupported figure; model text is shown as plain text, under a CSP with no inline script.
- **What is stored (disclosed).** Each question with the signed-in email. No answers, no IP address, no earlier turns.
- **Where data goes.** Questions and tool results go to Google and Groq; Chrome's voice input sends audio to Google.

**Not built, on purpose:** Turnstile and a daily per-user cap. Rate limits do not stop rotation of accounts; the kill
switch is the backstop.

## 8. Known limits and next steps

- **Screening, not valuation.** No construction cost, gate count, terminal area or non-airline revenue.
- **Small airports score high on percentiles** (BGR 81 vs BOS 31); the size prior (10%) is a weak counterweight. The agent shows
  boardings next to every score.
- **Judgement, no backtest.** Weights, the airside thresholds and the multipliers are stated as judgement.
- **Seed list is short:** six airports. Others may have caps, curfews or recent projects the agent does not know, and it
  says so.
- **Proxies.** Unmet demand is an upper bound that includes weak demand, not only capacity. Delay data covers reporting
  carriers and cannot separate the runway from weather exactly; the SFO airside flag rests on a window that includes a
  runway closure. Carrier mix uses the operating airline, so regional partners hide some concentration.
- **The number guard checks values, not units or meaning.** The audit log is best-effort.
- **Evaluation:** n = 1 per case; the judge is an LLM and is not yet calibrated.
- **Data is a snapshot.** Each tool result carries its data dates; refreshing needs a rebuild.

**Next steps, in a regulated enterprise:**

1. **Model endpoint inside the company's VPC** (paid, no-training, with data residency), behind the same adapter.
2. **Server-side speech** with a contracted provider: no audio to a consumer browser service, consistent voices.
3. **NPV inputs:** construction cost benchmarks, airline yield and non-aeronautical revenue, so the score can become a
   return estimate.
4. **Gate and terminal-area data** (airport master plans, FAA ACIP), for a real capacity-per-passenger measure in place
   of the proxies.
5. **Sensitivity of the cut-offs:** vary the thresholds and multipliers as 4.8 varies the weights, report how stable the
   top 10 is, and replace judgement weights with ones that survive it.
6. **Larger, repeated evals:** more cases, several runs per case, a regression gate on every prompt or scoring change.
7. **Hardening:** a global daily cost cap, per-user quotas and a scheduled 30-day purge of the audit log.
8. **Extend the seed list** (other noise curfews and caps, recent terminal projects), and re-date the SNA cap row when
   CY2026 totals are published.
