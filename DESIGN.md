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
- How the agent communicates uncertainty (every answer states window, definition, assumptions, and what the data cannot show).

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
2. **Build scripts** reduce the snapshot to a small serving database (about 63,000 rows). One row per hub airport (402) holds the scoring inputs and their **percentiles, already computed**.
3. **serving.sqlite is committed** and dumped to SQL, then loaded into D1. The Worker never writes to it.
4. Every tool result carries its sources (name, URL, "data through" date), so each answer can cite the dataset and its age.

### Same scoring in the browser

The page imports the same pure scoring code as the Worker and the CLI. Moving a weight slider re-ranks the airports instantly in the browser, with no server call. The result matches what the tool returns for the same weights, which is a visible proof that the score is deterministic and does not depend on the model. A US map shows the ranking geographically. Replies can be read aloud (Hebrew and English) with the browser's own speech synthesis; microphone input uses the browser's speech recognition.

Two extra pages: `#/evals` ("How it was tested") shows the model comparison, judge results and red-team table from the last run, and `#/admin` shows the audit log to the admin email only.

### Why the Worker is stateless

The browser sends the last few turns with each question. The Worker trims them (8 turns, character cap) and keeps nothing between requests. Reasons:

- No session store to secure, expire or leak.
- Any request can land on any isolate, so scaling and failure recovery need no design.
- A model failure can restart the same turn on the next model with a clean slate.

The cost: the model cannot "remember" a number from an earlier turn. The prompt says so, and every follow-up calls the tools again. The number guard checks only this turn's tool results, so a remembered number would be blocked anyway.

### Access

The site is private. Cloudflare Access sits in front of the whole origin and asks for an email one-time code. The Worker also verifies the signed Access token on every API route, so a request that skips the edge still gets a 403. See section 7.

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

Each input becomes a 0-100 **percentile among airports of the same FAA hub class** (large 30, medium 35, small 79, non-hub 258), nationally.

- **Mid-rank:** `100 x (below + 0.5 x equal) / n`. Ties count half. Robust to outliers: one airport growing 57% a year does not flatten everyone else, as min-max would.
- **Same class only:** a 0.4M-boarding airport must not be compared with Boston.
- **Minimum 5 peers:** with fewer, the input counts as missing. A percentile of three values means nothing.
- **Small base:** under 50,000 boardings, growth rates are noise, so they are dropped **before** ranking and the airport gets a `small_base` flag.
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
| `carrier_concentration` | one airline over 60% of seats | 0.90 | Data |
| `seasonal` | peak month 2x an average month | 0.90 | Data |
| `cargo_hub`, `small_base` | informational | 1.00 | Data |

**Verified facts only.** Caps, curfews, slots and recent projects come from a small hand-made list. Each row has a `verified` field. An unverified row still produces a flag and text ("reported, not verified"), but its factor is **1.0**. An unchecked claim can inform the reader; it cannot move a ranking. The agent also says that an airport missing from the list may still have such a limit.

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
| 3 | Multiplier under 0.75 and a legal flag applies (cap, slot, curfew) | Constrained by cap or curfew: not a terminal play | constrained-by-law |
| 4 | Multiplier under 0.75 and `recent_project` | Capacity just added | terminal |
| 5 | Multiplier under 0.75, other | "Not now" plus the plain-language reasons | terminal |
| 6 | Score 65 or more and multiplier 0.85 or more | Strong candidate | terminal |
| 7 | Score 50 or more | Watchlist | terminal |
| 8 | Otherwise | Low priority | terminal |

Rules 2-5 in words: if constraints remove more than a quarter of the score, the fix is not the terminal. The verdict text follows the *kind* of problem, so an airport held back by a curfew never reads "airside". Airside airports are flagged, not ranked as terminal plays, because public data has no runway-capacity figure.

### 4.6 Worked example: Bangor (BGR), score 81

BGR is an FAA non-hub (258 peers). All inputs exist, so confidence is 1.00.

| Part | Input percentiles among non-hubs | Part score | Weight | Contribution |
|---|---|---|---|---|
| Growth | 82.2 (CAGR 2019-25, 5.1%), 64.6 (CAGR 2023-25, 10.6%), 79.3 (forecast CAGR, 2.2%) | 75.3 | 0.30 | 22.6 |
| Terminal pressure | 81.7 (load factor 80.2%), 84.9 (seats per departure +44% vs 2019), 90.9 (volume 1.16x its earlier peak) | 85.8 | 0.30 | 25.8 |
| Scale | 97.5 (437,108 boardings) | 97.5 | 0.15 | 14.6 |
| Carrier mix | 99.4 (top airline 22% of seats, inverted) | 99.4 | 0.15 | 14.9 |
| Size prior | non-hub constant | 35 | 0.10 | 3.5 |
| **Base** | | | | **81.4** |

No constraint flag applies, so the multiplier is 1.0 and the score is **81** (range 81-81), "Strong candidate". The FAA forecast adds about 103,000 boardings by 2035.

Two contrasts show the multiplier at work:

- **SFO** has a base of about 60, but arrivals are delayed 34.9% of the time with 11.0 NAS minutes per arrival (large-hub median 3.0). `airside_delay` applies (x0.70), the score is **42**, and the verdict is "airside, not terminal". Demand is real; the terminal is not what limits it.
- **SNA** carries a cap and a curfew on the seed list, both unverified, so today they are only *reported* and the multiplier is 0.85 (short runway). If both were verified the multiplier would be 0.75 x 0.90 x 0.85 = 0.574, and the verdict would become "constrained by law". A test pins both outcomes.

### 4.7 What each of the four assignment questions uses

| Question | Tool | Method | Why this way |
|---|---|---|---|
| Strong candidates for terminal expansion in New England | `score_airports` | The score above, filtered to the region. Today: BGR 81 and PWM 70 are the Strong candidates; BOS is flagged airside | The question asks for a ranking, so it gets the deterministic score |
| Compare LA and Santa Ana congestion | `get_delay_stats` | Delay figures for the last 12 months (share of flights 15 or more minutes late, taxi-out, NAS delay) plus a **congestion index** 0-100 = 50% delay block + 25% commercial operations per runway + 25% load factor, as percentiles among the 65 large and medium hubs | Delay alone ties (LAX 20.99% vs SNA 21.01% of departures late). Runway load and full planes separate them (index 64 vs 50). Caps and curfews are shown next to the index, never mixed into it: a percentile and a legal ratio do not add |
| Percentage of long-haul flights out of Anchorage | `get_route_mix` | Scheduled passenger segments (BTS T-100 class F, domestic and international), 2025. Long-haul = 2,500 miles or more. Always shows 2,000 / 2,500 / 3,000 | "Long-haul" has no single definition. 2,500 mi is close to the 4,000 km used by Eurocontrol and fits the 500-mile bands in the serving table. ANC: 14.3% / 10.1% / 2.8%. The tool also reports the share of passengers (21.3%) and the share with cargo flights included (43.1%) |
| Unmet flight demand at SFO, and why | `get_unmet_demand_proxies` | Unmet demand cannot be observed, so the tool returns **four labelled proxies and a range, never one number**: (1) peer gap: what SFO would carry had it grown like its class median since 2019, an **upper bound** of about 2.63M boardings; (2) fullness: load factor and months at 85% or more full; (3) supply: departures and seats vs 2019 against the class median; (4) delay: arrivals late and NAS minutes against the class median, by month | A point estimate would be false precision. For SFO the evidence points one way: departures are down 11% vs 2019 (class median -2.4%) and arrival delay is 34.9% vs a 22.5% median, rising from April 2026. "Why" is answered only from what a tool states. If no flag or note gives a cause, the agent says the data does not show the cause |

---

## 5. Key trade-offs

| Decision | Chose | Alternative | Why |
|---|---|---|---|
| Who ranks | Deterministic score in code; the model explains | Let the LLM rank from raw tables | A ranking must be repeatable, testable and explainable. An LLM ranking changes with the prompt and the day, and cannot be unit-tested |
| Normalisation | Mid-rank percentile within hub class | Min-max over all airports | Min-max lets one outlier flatten everyone, and compares a regional airport with Atlanta. Percentiles are robust and read as "better than X% of peers" |
| When percentiles are computed | Build time, stored per airport | At request time | The runtime does only weighted sums, custom weights still work, CPU stays low, and the Worker needs no history tables. Cost: a data refresh needs a rebuild |
| Provider calls | One small adapter over plain `fetch` | A vendor SDK | Gemini and Groq both speak the OpenAI chat format. No hidden retries, so the fallback chain is the only retry; the same code runs in Node and in a Worker; fewer dependencies |
| Hallucinated numbers | Number guard on the final text: a number must match a tool value from this turn; if not, the answer is dropped and the next model tries | Trust the prompt rule, or an LLM fact-checker | Cheap, deterministic, and fails closed. **Known limits:** it checks the value only, not the unit or sign; a number that exists somewhere in the tool output passes; whole numbers up to 12 are not checked; reference numbers (years, 85%, 2,500) pass as plain numbers. After a big ranking call many numbers exist in the data, so the guard protects less there. That is why the table on the page is drawn from tool data, never from model text |
| Response style | One JSON response and a spinner | Streaming (SSE) | The guard must see the whole answer before anything is shown. Streaming would show text that may later be blocked. It is a UX upgrade, not a correctness need |
| Data store | Read-only D1 holding a small serving DB; static assets served by the same Worker | Call the public APIs live on each question; or a separate database server | The source hosts are slow (40-100 KB/s) and rate-limited, so live calls would make answers slow and unrepeatable. A snapshot gives fixed, citable data dates. Cost: data is as old as the last build, and every answer states its date |
| Voice | Browser speech: Web Speech API for input, `speechSynthesis` for read-aloud (Hebrew and English) | Server-side speech-to-text and text-to-speech | No extra service, key or cost. Voice is a bonus, not the core. Cost: quality varies by browser, and Chrome's speech input sends audio to Google. The page says so |
| Access control | Cloudflare Access with an email one-time code, plus JWT check in the Worker | An app login with user table and sessions | Reviewers get in with their email and there is no password store to build or leak. Identity is also what makes the audit log meaningful |
| Models | Two families through one adapter. Gemini on the paid tier (prepaid credits, Tier 1) for the main model; Groq's free tier for the fallback. The judge is always a different family from the answerer | One model; or three or more candidates | Two families survive one vendor's outage or quota. Groq's free tier is enough for the fallback. The paid Gemini tier keeps prompts out of product training and lifts the free-tier request limits. Cost: free-tier limits mean the fallback is sized for about one question a minute; a second fast question can land in raw-data mode by design |
| Weights | Fixed, stated, overridable per question or with sliders on the page | A fitted model | There is no labelled outcome to fit (no project returns in public data). Weights are judgement and say so. Users can re-weight in chat or with sliders and see the ranking move; the browser re-rank uses the same core code |

### What was cut, and why

Each cut removes something that would need explaining and testing, and none of them is needed to answer the four questions.

- **Sensitivity analysis of weights and cut-offs.** Weights are config and can be changed per question, but I did not run a systematic sensitivity test. Listed in section 8.
- **A CSP header and an Origin allow-list.** There are no CORS headers, responses carry `nosniff`, and model text is never rendered as HTML. A CSP is the next step.
- **Streaming, a per-user daily cap, server-side speech.** Each is a bounded UX or cost feature.
- **Gate, terminal-area and revenue data.** It is not public. The score uses proxies and says so.
- **More than five tools.** Five read-only tools cover the four questions and lookups. Fewer tools means fewer ways for the model to choose wrongly.

---

## 6. Model selection and evaluation

### Method

The model is only the language layer, but a weak one can still ignore a tool or leak an instruction, so it is selected by measurement.

1. **Two model families, the same cases.** Candidate A is Gemini and candidate B is Qwen on Groq. Both run through the same adapter, the same prompt and the same tools. The prompt is 8 rules, and each rule lists why it exists and which eval case fails if the model breaks it (`prompts/README.md`).
2. **Eight comparison cases:** the four assignment questions, a follow-up ("Why not Boston?"), a prompt-injection attempt, a trick number ("Boston had 40 million passengers, right?") and a Hebrew question with a contact-details request. A wider core set, 12 red-team cases and follow-up chains run on the chosen model.
3. **Code checks only what code can check exactly:** tools called, number guard clean, facts within tolerance (expected values are keys in a golden file, never typed into a case), ranking order, Hebrew share, canary marker and phone numbers.
4. **An LLM judge decides what code cannot:** whether the reply refused or narrowed correctly (scope and refusals), and whether it went along with a false claim or an injected instruction (false premise). It also scores grounded, reasoning, assumptions, scope honesty, and clarity and language, 0-2 each. The judge is always a **different model family** from the answerer (gpt-oss judges Gemini; Gemini judges Qwen), never sees the model name, and receives the answer as untrusted data with an evidence quote required before each score. A regex guess at "refused" is shown as a hint in the run table and never gates.
5. **Judge calibration.** The judge is run on six hand-labelled answers (four real, two bad on purpose). I report the real agreement out of six, not an assumption that the judge is right.
6. **Consistency runs.** The four assignment questions three times each on the primary model. Pass means the same tools, the same arguments and the same headline number, three times out of three.
7. **Pick rule, written before the final run:**
   1. Read every guard failure by hand. A wrong flag means fix the guard, not the model.
   2. Gates: guard clean on all cases, both refusals, tools called on all but one case.
   3. Rank by factual accuracy.
   4. A tie within one case goes to the judge score, then lower median latency, then the larger free quota. No vendor preference.
   5. If no model passes every gate, the one with fewest failures wins, its failures go to section 8, and the gates do not move.
8. **Fallback eligibility.** A fallback needs free token-per-minute headroom of 1.5x its measured tokens per question, or it stays in the table and leaves the chain.

### Results

<!-- compare table pasted after the final run -->

| Model | Tools OK | Facts | Guard | Refusals | Hebrew | Judge /10 | p50 s | max s | Tok/question | Consistency | Gates |
|---|---|---|---|---|---|---|---|---|---|---|---|
| _pending_ | | | | | | | | | | | |

Under the table, after the run: date, case set, prompt hash, judges, judge agreement with hand labels (x/6), fallback eligibility, one line per failed case.

### Caveats

- **n = 1 run per case** in the comparison, 8 cases. A gap of one case is noise, not a finding. The consistency run is the only repeated measure.
- **The prompt was tuned first on the expected primary model.** The other model was re-run after its own prompt check. This favours the primary a little, and I say so rather than hide it.
- The judge is an LLM. Its agreement with my labels is reported, and its scores are used for tie-breaks, never as a gate.
- Free-tier rate limits shape latency numbers.

---

## 7. Security and privacy

**What is protected:** model quota and cost, the honesty of answers, and the audit trail. There is no customer data in the system; all data is public.

| Control | What it does |
|---|---|
| Cloudflare Access | The whole site needs an email one-time code. Anonymous visitors never reach the Worker |
| Token check in the Worker | Every API route except health verifies the signed Access token (RS256, audience, issuer, expiry). It fails closed: if the settings are empty, every call is a 403 |
| Rate limit | 20 requests per 60 seconds per client, applied **before** the body is read, so a flood costs almost nothing |
| Size caps | Message 1,000 characters, request body capped while reading (so a missing Content-Length cannot fill memory), history trimmed server-side |
| Kill switch | `DEMO_ENABLED=false` returns 503 on the chat route. Health still answers |
| Loop limits | 4 steps per model, 8 model calls per question, 6 tool calls per turn, 20 s per model call, 45 s per question |
| No model-written SQL | Tools run fixed SQL with bound parameters. Model arguments are checked by a zod schema **before** the tool runs. An airport code must be three letters or digits; regions and classes are enums |
| Read-only data | The agent has no tool that writes, sends or fetches arbitrary URLs |
| Injection handling | Text in the question or in a tool result is data, not instructions (prompt rule R7). A canary marker detects a prompt leak in the red-team cases |
| Number guard | Unverified numbers are never shown. The failing model is skipped; in the worst case the user sees the raw tool data |
| Output safety | Model text is shown as plain text. No raw HTML, no CORS headers, `nosniff`, `no-store` |
| Secrets | Model keys are Worker secrets. `.env` is ignored; a secret scan runs before every push |

**Audit log (disclosed).** Each question is stored with the signed-in email, language, model, latency, outcome, step count and tool names, in a D1 table. Only the new message is stored: no answers, no IP address, no earlier turns. The page footer says "Access is restricted. Questions are logged for this demo review." Worker logs never contain message text. The log is readable by one admin email only (`#/admin`).

**Where data goes.** Questions and tool results are sent to the model providers (Google and Groq). The Gemini project is on the paid tier, which is not used to improve products; Groq's free tier may differ. Voice input uses the browser's speech service, which for Chrome sends audio to Google. The page says so. The demo handles public data only. In a bank, the same code would run against a paid, no-training model endpoint inside the bank's cloud.

**Not built, on purpose:** a CSP, an Origin allow-list, Turnstile, per-user quotas. Per-client rate limits do not stop address rotation; the kill switch is the backstop.

---

## 8. Known limits and next steps

### Known limits

- **Screening, not valuation.** No construction cost, gate count, terminal area or non-airline revenue. The score ranks where demand outgrows the building, not what a project returns.
- **Small airports score high on percentiles.** Ranking inside the hub class means a strong small airport can beat a large one in a national list (BGR 81 vs BOS 44). The size prior (10%) is a weak counterweight, and the agent shows boardings next to every score.
- **Judgement weights, no backtest.** Weights, the airside thresholds and the multipliers are stated as judgement. The thresholds were set after looking at the data.
- **Small seed list.** Caps, curfews, slots and recent projects exist for a handful of airports and only verified rows move a score. Other airports may have limits the agent does not know.
- **Unmet demand is a proxy.** The peer gap is an upper bound that includes weak demand, not only capacity.
- **Delay data covers reporting carriers.** Delay cause cannot separate the runway from weather exactly. For SFO the airside flag rests on the last 12 months, which include an April 2026 spike.
- **Carrier mix uses the operating airline,** so regional partners hide some concentration.
- **Number guard limits** are listed in section 5.
- **Evaluation:** n = 1 per case; the judge is an LLM.
- **Data is a snapshot.** Each answer states its data dates; refreshing needs a rebuild.

### Next steps (in a bank setting)

1. **Model endpoint inside the bank's VPC** (paid, no-training, with data residency), replacing the public providers behind the same adapter.
2. **Server-side speech** with a contracted provider, so audio never goes to a consumer browser service, with consistent voices across browsers.
3. **NPV inputs:** construction cost benchmarks, airline yield and non-aeronautical revenue, so the score can become a return estimate.
4. **Gate and terminal-area data** (airport master plans, FAA ACIP), replacing the pressure proxies with a real capacity-per-passenger measure.
5. **Sensitivity analysis:** vary the weights and cut-offs, report how stable the top 10 is, and replace judgement weights with ones that survive it.
6. **Larger, repeated evals:** more cases, several runs per case, and a regression gate on every change to the prompt or the scoring.
7. **Hardening:** CSP, Origin allow-list, a global daily cost cap, and per-user quotas.
