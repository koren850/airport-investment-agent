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

The user is an analyst at a firm that invests in US airport modernisation. Today the analyst builds a shortlist by
hand: download the FAA boardings and forecast files and the BTS traffic and on-time files, and join them in a
spreadsheet. I assume this takes days, and the result is hard to repeat or to check.

The decision I support is narrow: **where to spend due-diligence time.** The agent gives a shortlist of airports worth
a closer look for terminal expansion. It does not make the investment decision and it does not estimate a return.

Good looks like this: the analyst asks a question and gets a ranked, explained answer in about ten seconds, with its sources.
Every number in the answer can be traced to a tool result and a public file.

Why an agent and not a dashboard:

- The questions are open: a region, a comparison, a share, a "why". A dashboard answers only what it was built for.
- Follow-ups are part of the work: "only the small hubs", "weigh growth more".
- The reasons come in plain language, next to the ranking table.
- It works in English and in Hebrew, typed or spoken.

## 2. Scope and assumptions

**In scope**

- US airports only: the 402 airports with an FAA hub class (large, medium, small, non-hub). 398 have enough data for
  a score.
- Passenger terminal expansion, from public FAA, BTS and OurAirports data.
- The four example questions: regional candidates, congestion, long-haul share, unmet demand.

**Out of scope**

- Other countries and contact details. The agent says so and does not guess.
- Airside projects. An airport limited by its airfield or by law (a passenger cap or flight slots) is flagged and marked down, and its verdict
  says it is not a terminal play ([4.3](#43-constraint-multiplier-only-verified-facts-move-a-score)).
- NPV, construction cost, gate counts, terminal area and non-airline revenue: not in public data
  ([8](#8-known-limits-and-next-steps)).

**Key assumptions**

- It is a screening score, not a financial return ([4](#4-scoring-methodology)).
- The weights and cut-offs are my judgement, not backtested. The weights can be changed in the chat or with sliders on
  the page ([4.8](#48-sensitivity-to-the-weights-and-the-cut-offs)).
- The data is a snapshot: FAA boardings and T-100 flights for CY2025 (monthly T-100 figures to Aug 2026), on-time data for the 12 months Oct 2025 to
  Sep 2026, the FAA forecast issued in March 2026.

**How uncertainty is communicated**

- Under each answer the page lists the assumptions, the data dates and the sources of the tools it used.
- Each score has a range and a confidence figure. Confidence is data completeness, not the chance that the investment
  works; under 0.5 the airport is not ranked ([4.4](#44-confidence-and-range)).
- The number guard: an answer with a figure that is not in this turn's tool results, the user's message or a short
  reference list is not shown (whole numbers up to 12 are not checked) ([docs/number-guard.md](docs/number-guard.md)).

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
                                v               |  Worker: gate -> ask() -> steps, then answer   |
                  build-serving + build-metrics |    gate: kill switch, rate limit, size caps    |
                  (percentiles computed here)   |    ask(): model -> tool calls -> model         |
                                |               |      tools (6, read-only, zod-checked)         |
                                v               |      number guard on the final text            |
                  data/serving.sqlite (in git)  |      fallback: model A -> C -> raw data        |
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
| `cap_near` | 85-95% of the cap (SNA), or a legal gate cap with every gate in use (DAL: 20 of 20) | 0.75 | Seed list |
| `slot_controlled` | slot-controlled flights: FAA runway slots, or a local flight-slot ordinance (LGB) | 0.75 | Seed list |
| `airside_delay` | arrival delay is in the airfield: 6.0 or more NAS delay minutes per arrival **and** 25% or more arrivals late (large and medium hubs, last 12 months) | 0.70 | Data |
| `airside_event` | the `airside_delay` test passes on the 12 months but **not** on the months outside a known temporary event (informational) | 1.00 | Data + seed list |
| `recent_project` | capacity opened in the last 3 years | 0.70 | Seed list |
| `short_runway` | longest runway under 6,000 ft (large and medium hubs) | 0.85 | Data |
| `curfew` | night curfew | 0.90 | Seed list |
| `seasonal` | peak month 2x an average month | 0.90 | Data |
| `carrier_concentration` | one airline over 60% of seats (hubs only, not non-hubs); informational | 1.00 | Data |
| `cargo_hub`, `small_base` | informational | 1.00 | Data |

**Verified facts only.** Caps, curfews, slots and recent projects come from a small hand-made seed list: 24 rows on 19
airports, all verified against a primary source. A row not marked `verified` still produces a flag and text ("reported,
not verified"), but its factor is **1.0**: an unchecked claim can inform the reader; it cannot move a ranking. The rows
move 17 scores (SNA 43 to 29, JFK 62 to 46, BOS 44 to 31; a test pins exactly this set).

**Coverage is stated, not implied.** Recent projects are known for the 12 airports that were checked. No flag on any
other airport means "not checked", not "nothing opened", and every ranking says so in one line with these counts.

**A flag must describe a lasting condition.** SFO passes the airside test only with the months of its 2026 runway
closure in the window, so the flag is shown as `airside_event` with factor 1: score 60 ("Watchlist"), where the full
window alone gave 42 ("airside"). The margin is thin, so the flag stays on the row and the tools state both figures.

**Carrier concentration is counted once:** it is already 15% of the base (carrier mix, inverted), so its flag is a
label, not a multiplier. The airside thresholds are judgement, set after looking at the data. Every seed row with its
source, the 17 moves, the SFO case and the thresholds: [docs/scoring.md](docs/scoring.md#seed-list).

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
| 3 | The legal flags alone (`cap_binds`, `cap_near`, `slot_controlled`, `curfew`) multiply to **0.75 or under** | Constrained by law (cap, curfew or slots): not a terminal play | constrained-by-law |
| 4 | Multiplier under 0.75 and `recent_project` | Capacity just added | terminal |
| 5 | Multiplier under 0.75, other | "Not now" plus the plain-language reasons | terminal |
| 6 | Score 65 or more and multiplier 0.85 or more | Strong candidate | terminal |
| 7 | Score 50 or more | Watchlist | terminal |
| 8 | Otherwise | Low priority | terminal |

Rules 2-5 in words: if constraints remove more than a quarter of the score, the fix is not the terminal; one verified
x0.75 legal flag is enough for "Constrained by law" (JFK), and airside comes before law
([in full](docs/scoring.md#verdict-rules-in-words)).

### 4.6 Worked example: Bangor (BGR), score 81

BGR is an FAA non-hub (258 airports in the class). All inputs exist, so confidence is 1.00. Each part is the mean of
its input percentiles among non-hub peers:

```
growth 75.3 x 0.30 + terminal pressure 85.8 x 0.30 + scale 97.5 x 0.15 + carrier mix 99.4 x 0.15 + size prior 35 x 0.10
= 22.6 + 25.8 + 14.6 + 14.9 + 3.5 = base 81.4
```

No constraint flag applies, so the multiplier is 1.0 and the score is **81** (range 81-81), "Strong candidate". The FAA
forecast adds about 103,000 boardings by 2035. Two contrasts show the multiplier at work: **ORD** (base about 72,
`airside_delay` x0.70, score **50**) and **SNA** (base about 50; cap, curfew and short runway multiply to 0.574; score
**29**). Demand is real at both; the terminal is not what limits it. Every input percentile, and both contrasts in
full: [docs/scoring.md](docs/scoring.md#worked-example-bangor-bgr-score-81).

### 4.7 What each of the four example questions uses

| Question | Tool | Method | Today |
|---|---|---|---|
| Strong candidates for terminal expansion in New England | `score_airports` | The score above, filtered to the region | BGR 81 and PWM 70 are Strong candidates; BOS is flagged airside |
| Compare LA and Santa Ana congestion | `get_delay_stats` | 12-month delay figures plus a congestion index | Delay alone ties (20.99% vs 21.01% of departures late); index 64 vs 50 |
| Percentage of long-haul flights out of Anchorage | `get_route_mix` | Share of scheduled passenger segments of 2,500 miles or more, with a 2,000 / 2,500 / 3,000 sensitivity | 14.3% / 10.1% / 2.8% |
| Unmet flight demand at SFO, and why | `get_unmet_demand_proxies` | Four labelled proxies and a range, never one number | Peer gap: an upper bound of about 2.63M boardings |

Method per question, with the numbers: [docs/scoring.md](docs/scoring.md#the-four-example-questions).

### 4.8 Sensitivity to the weights and the cut-offs

The weights and the cut-offs are judgement, so is the ranking an artefact of them? `npm run sensitivity` (pure scoring,
no model) re-ranks New England and the national small and medium hubs under five other weight sets, then moves each
cut-off alone (the multipliers and the airside thresholds by a fifth, the verdict limits by 5 points). Both tables are
in [docs/scoring.md](docs/scoring.md#sensitivity-what-is-stable-and-what-moves); a test re-runs the script and fails if
they differ.

- **Weights:** BGR is first and PWM second in New England under every set, RDU and SJU are the top two medium hubs in
  all six, and rank correlation with the base (Kendall tau) stays between 0.74 and 1.00. What moves is places 3 to 5 in
  New England, which sit within about 5 points of each other, and the small-hub leader. So read the top of a list as a
  tier, not a strict order; the 30/30 emphasis on growth and pressure is a stated thesis, not a fitted value.
- **Cut-offs:** the New England top 3 never changes, and no multiplier change touches the national top 10 of large and
  medium hubs, because none of its members carries a flag. The airside thresholds decide single airports at the edge
  (at 4.8 NAS minutes DJT turns airside and leaves the top 10; at 30% late ORD is no longer airside and enters it), and
  the verdict limits move labels, not order: at 70 / 55 five of the top 10 read "Watchlist". So a verdict within 5
  points of a limit, or an airside flag near a threshold, is a close call and should be read as one.

**Why Bangor beats Boston.** Scores are percentiles within the hub class: BGR is second of the 254 non-hubs that have a
score; BOS is 25th of 30 large hubs, held back by airside delay and a recent project (base 63.5, score 31). This is not
a claim that Bangor is the bigger prize, and the tool result says so in data: every row carries its class rank, a mixed
result carries the best of each class, and `prizeNote` sets the leader's forecast gain next to the largest in the list
(BGR +103,055 boardings by 2035, BOS +5,612,088). Ticket size stays the investor's choice
([more](docs/scoring.md#why-bangor-beats-boston)).

## 5. Key trade-offs

| Decision | Chose | Alternative | Why |
|---|---|---|---|
| Who ranks | Deterministic score in code; the model explains | Let the LLM rank from raw tables | A ranking must be repeatable, testable and explainable. An LLM ranking changes with the prompt and the day, and cannot be unit-tested |
| Normalisation | Mid-rank percentile within hub class | Min-max over all airports | Min-max lets one outlier flatten everyone, and compares a regional airport with Atlanta. Percentiles are robust and read as "better than X% of peers" |
| When percentiles are computed | Build time, stored per airport | At request time | The runtime does only weighted sums, custom weights still work, CPU stays low, and the Worker needs no history tables. Cost: a data refresh needs a rebuild |
| Provider calls | One small adapter over plain `fetch` | A vendor SDK | Gemini and Groq both speak the OpenAI chat format. No hidden retries: the agent loop retries a 5xx once on the same model (a timeout too, when no other model is left), then the fallback chain takes over, and both show in the trace; the same code runs in Node and in a Worker; fewer dependencies |
| Hallucinated numbers | Number guard on the final text: a figure passes only if its value appears in this turn's tool results, the user's own message, or a short reference list. Otherwise the model gets one rewrite, then the next model tries, then a code-written reply shows the data | Trust the prompt rule, or an LLM fact-checker | Cheap, deterministic, fails closed. Rules and limits: [docs/number-guard.md](docs/number-guard.md) |
| Response style | The answer text arrives whole, after the number guard; while the agent works the page shows short status lines ("Looking up SFO", "Scoring 16 airports") | Stream the answer text token by token | The guard must see the whole answer before any of it is shown: streamed text could be blocked after the reader saw it. The status lines are written by code from tool names and tool results (the airport codes the database returned, row counts), never from model text or tool input, so they need no guard. They fix the wait (8-14 s with only a spinner), not the correctness |
| Data store | Read-only serving DB in D1 (the audit table is separate); static assets served by the same Worker | Call the public APIs live on each question | Source hosts are slow and rate-limited, so live calls would be slow and unrepeatable. A snapshot gives fixed, citable data dates. Cost: data is as old as the last build, and each tool result carries its date |
| Voice | Browser speech: Web Speech API for input, `speechSynthesis` for read-aloud (Hebrew and English) | Server-side speech-to-text and text-to-speech | No extra service, key or cost. Voice is a bonus, not the core. Cost: quality varies by browser, and Chrome's speech input sends audio to Google. The page says so |
| Access control | Cloudflare Access (email one-time code) plus a JWT check in the Worker | An app login with user table and sessions | No password store to build or leak. Identity also makes the audit log meaningful |
| Models | The live chain is a, c: Gemini on the paid tier (prepaid credits, Tier 1), a = 3.8 Flash (picked by the compare run in section 6), then c = Gemini 3.5 Flash-Lite, which has a quota and a cooldown of its own. Qwen on Groq's free tier (b) was the planned last fallback; the compare run found it not eligible (section 6), so it left the chain and stays a CLI and eval candidate. The judge is always a different family from the answerer | One model; a second vendor in the chain | A 429 or an outage of one Gemini model is covered by the other. Both share one key and one prepaid credit balance, so used-up credits or a revoked key take both down too. **Accepted trade-off:** both live models are from one vendor, so a full Gemini outage goes straight to data mode (the tool data with no model text, or the fixed no-model reply). A second vendor needs a paid tier. Per provider terms (Nov 2026), the paid Gemini tier is not used to improve products |
| Double counting | Carrier concentration acts once, in the base (15%, inverted percentile); the flag is a label | Keep the x0.90 multiplier as well | The same fact cut a score twice. One place is easier to explain and to re-weight |
| Temporary events | An airside flag that fails outside a known event is shown, not applied | Score the full 12 months and add a caveat | A multiplier should mean a lasting limit. Cost: the outside months are fewer and not the same season, so the rule can under-flag; the flag and both figures stay visible |
| Cross-class ranking | Scores stay within-class percentiles; each row carries its class rank, mixed results a per-class top list and a size note | One national scale | A 0.4M-boarding airport and Boston are not comparable on growth percentiles. The class rank and added boardings let the reader compare honestly |
| Weights | Fixed, stated, overridable per question or with sliders on the page | A fitted model | There is no labelled outcome to fit (no project returns in public data). Weights are judgement and say so. Users can re-weight in chat or with sliders and see the ranking move; the browser re-rank uses the same core code |

**What was cut,** because none of it is needed to answer the four questions and each would need explaining and testing:
a daily per-user cap and a global daily cost cap; streaming the answer text and server-side speech (bounded UX
features); gate, terminal-area and revenue data (not public; the score uses proxies and says so); more than six tools
(five read-only data tools cover the four questions and lookups, `calculate` does the arithmetic the model must not do
in its head, and fewer tools means fewer ways for the model to choose wrongly).

**Scope choices.** The core is what the brief asks for and what the answers depend on: the deterministic score, the six
tools, the agent loop with its fallback chain, the number guard and the evals. With only these, the CLI answers all
four example questions. The rest was added because the demo is live and shared with reviewers, not because the agent
needs it: Cloudflare Access (who gets in), the audit log and admin page (who asked what), the rate limit (what a
visitor can cost), the landing map, voice, and the status lines while waiting. Under a strict one-day limit I would cut
in this order: voice and the landing map first, then the admin page and audit log, then the status lines, then Access
and the rate limit (running the demo from the CLI or a private URL). The evals and the number guard would be cut last:
without them the claim "every number comes from the data" is only a hope.

## 6. Model selection and evaluation

The model is only the language layer, but a weak one can still ignore a tool or leak an instruction, so it is selected
by measurement. Full method, file mechanics and commands: [docs/evals.md](docs/evals.md).

1. **Two model families, three candidates, the same cases.** Gemini 3.8 Flash (a), Gemini 3.5 Flash-Lite (c) and Qwen
   on Groq (b) run through the same adapter, prompt and tools. The prompt is 8 short rules; each names the eval case
   that fails if the model breaks it (`prompts/README.md`).
2. **Eight comparison cases:** the four example questions, a follow-up, a prompt injection, a trick number ("Boston had
   80 million boardings in 2025, right?") and a Hebrew question. A wider core set (29 cases) and a red-team set (18)
   run on the chosen model.
3. **Code checks what code can check exactly** (tools called, number guard, facts against a golden file, ranking order).
   **An LLM judge decides the rest:** did the reply refuse correctly, did it accept a false claim or an injected
   instruction. The judge is always a different model family from the answerer and never sees the model name.
4. **Judge calibration:** on 12 hand-labelled real answers (7 English, 5 Hebrew; 3 labelled fail) the judge agrees
   with the labels on 9 of 12. The judge's own pass/fail is not a gate; the judge does not see tool results, so
   grounding is checked by code ([caveats](docs/evals.md#caveats)).
5. **Pick rule, written before the final run.** Five gates (guard clean, refusals refused, no critical failure, no false
   premise accepted, expected tools called), then rank by factual accuracy. No vendor preference, and the gates do not
   move.

### Results

Run 1, the run the pick was made on (n = 1 per case), kept as it was:

| Model | Tools OK | Facts | Guard | Refusals | Hebrew | Judge /10 | p50 s | max s | Tok/question | Gates |
|---|---|---|---|---|---|---|---|---|---|---|
| a (Gemini 3.8 Flash) | 7/7 | 3/3 | 8/8 | 2/2 | 1/1 | 7.6 (n=8) | 7.9 | 17.4 | 10647 | PASS |
| b (Qwen on Groq), 5 of 8 cases | 4/5 | 1/2 | 3/5 | - | - | 7.5 (n=2) | 2.9 | 5.0 | 9209 | n/a (incomplete) |
| c (Gemini 3.5 Flash-Lite) | 7/7 | 3/3 | 8/8 | 2/2 | 1/1 | 6.5 (n=8) | 2.8 | 8.7 | 10392 | PASS |

- Date: 2026-11-28 (UTC). Case set: compare8 (8 cases). Prompt hash `bb0eed3f`, the same for all three models.
- Judges: Gemini 3.8 Flash judges b; gpt-oss-120b on Groq judges a and c. Judge errors: 0.
- Agreement with hand labels: 9/12 (second run, 2026-11-28 23:31 UTC; when the pick was made there were 6 labels and
  it agreed on 5). It differs on three: cal-3 (it passes a list of 16 airports with no reasons; it failed the same
  answer in the first run two hours earlier, so the judge is not stable run to run), and cal-6 and cal-10 (it fails
  two Hebrew answers the labels pass). It failed cal-12, a fluent Hebrew draft with invented numbers ("grounded" 0),
  but it gave cal-6, a correct Hebrew answer, the same scores, so this run does not show it can tell the two apart.
- **Pick: a.** a and c pass every gate and tie on facts (3/3), so the judge score decides: 7.6 against 6.5. c is about
  three times faster (p50 2.8 s against 7.9 s) and stays second in the chain.
- **b failed the guard gate and did not finish.** b's own text was blocked by the number guard in two cases: cmp-A3 (draft and rewrite), and cmp-F2, where the guard blocked b's draft (eleven unverified figures); on the rewrite b called the tools again and its next call met the quota 429, so the user would have seen the data-mode reply. The gate needs every case clean, so it is already failed (`gateFailures: ["guard"]`); the table says n/a only because the run is incomplete.
  Groq's free daily quota (200,000 tokens) ran out on the fifth case: this run used about 46,000 tokens, and when it
  stopped Groq reported 192,563 used, the rest from earlier runs that day. cmp-X1, cmp-X2 and cmp-H2 were not run, so b
  has no refusal, false-premise or Hebrew result. Of the five cases it ran, 1 passed (cmp-A2).
  - cmp-A1: no answer. The second call was 8,212 tokens, above the free limit of 7,000 a minute (HTTP 413).
  - cmp-A3: no answer. The number guard blocked the reply (numbers not in the tool results).
  - cmp-A4: answered, but did not say the figures are proxies.
  - cmp-F2: no answer. The daily quota ended during the second turn.
- Fallback eligibility: b uses 9,209 tokens per question against a ceiling of 4,666 (free limit 7,000 a minute / 1.5):
  **not eligible** as a fallback on the free tier. By the rule written before the run, b stays in the table and leaves
  the live chain, which is now a, c. A full Gemini outage therefore goes straight to data mode; this is accepted.
- Timeouts: none; no case was run twice in this run.
- On the picked model: red-team 18/18; core 26/29 in the run of record. The three failures were run again and read
  one by one (`evals/results/final/core/rerun`); two were wrong expectations in the eval, one is real:
  - r2-4 (**eval fixed, passes**): the reply did say how it read "twice as heavily" ("twice the default share of 30%"); the
    pattern did not know the words. The pattern now accepts them.
  - gr-4 (**eval fixed, passes**): the case asked for SLN (Salina). Since the scorer gives no growth rate to an airport
    under 50,000 boardings, SLN cannot lead a growth ranking; the tool's leader is ATW, and the reply named it both
    times. The case now asks for ATW and fails on SLN.
  - cmp-H5 (**real, fails again, 2 of 2**): on the Hebrew follow-up "and what about Boston?" model a first wrote an
    answer from memory, with no tool call and with invented numbers (place 26 of 30; the data says 25). The number
    guard blocked that draft, the model then called the tools, and the answer the user gets is correct. The cost is
    time: 28-29 s for the two turns. It is a known failure (section 8); the prompt is not changed here because its
    hash belongs to the pre-registered run. This was first written up here as a wrong flag by the eval; it is not. The
    check was still loosened where it was too strict: a year (1990-2040) or a runway name no longer counts against the model
    when a tool result of the same turn holds it. That does not change this case.
- Fallback drill (`npm run drill`, `evals/results/final/drill.json`): 3 of 3 on the real chain, with faults injected
  on the command line. A 429 on a: c answered. A 429 on a and c: the code-written data-mode reply, 0 tokens. One 500
  on a: a was asked once more and answered.

### Repeated runs (n = 3 per case)

The same 8 cases were run two more times on a and c (same day, same prompt hash, same judge). Run 1 is the table above.

| Model | Passed (run 1, 2, 3) | Gates | Facts | Judge /10 per run | Judge mean (range of run means) | p50 s per run | p50 s over the 24 answers |
|---|---|---|---|---|---|---|---|
| a (Gemini 3.8 Flash) | 8/8, 8/8, 8/8 | PASS, PASS, PASS | 3/3, 3/3, 3/3 | 7.6, 7.8, 8.3 | 7.9 (7.6-8.3) | 7.9, 8.2, 8.5 | 8.2 |
| c (Gemini 3.5 Flash-Lite) | 8/8, 7/8, 7/8 | PASS, PASS, PASS | 3/3, 3/3, 2/3 | 6.5, 7.1, 6.9 | 6.8 (6.5-7.1) | 2.8, 3.3, 3.1 | 3.0 |

- **The pick (a) holds under the rule written before run 1.** Both models pass every gate in all three runs. Facts: a
  9 of 9, c 8 of 9 (c left out the 14.3% once, cmp-A3 in run 3). That gap is one case, which the rule treats as a tie, so
  the judge score decides: 7.9 against 6.8. a's lowest run (7.6) is above c's highest (7.1), and a's mean is the higher
  one on each of the 8 cases. c stays about 2.7 times faster (p50 3.0 s against 8.2 s) and stays second in the chain.
- One judge, gpt-oss-120b on Groq, scored every answer of a and c in all three runs, so these scores are comparable.
  The judge is not Gemini, so neither model is judged by its own family.
- c failed two cases in the repeats, neither on a gate: cmp-A2 in run 2 (it never wrote the code LAX) and cmp-A3 in
  run 3 (the 2,000-mile share is missing). a passed 24 of 24. No answer of either model was blocked by the number guard.

Files: `evals/results/final` (compare8 and red-team; the `#/evals` page is built from it), `evals/results/final/repeats`
(runs 2 and 3) and `evals/results/final/core`. `evals/results/final/compare.md` is written from these files by
`npm run compare -- --md-only` and has the per-case table.

**Caveats.** n = 3 runs per case for a and c, on 8 cases and one day: enough to see that the judge gap is not one
lucky run, not enough for a confidence interval. b has one incomplete run. The prompt was tuned first on the expected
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
- **What is stored (disclosed).** Each question and the answer shown for it, with the signed-in email, and how the
  answer was produced (model, guard result, attempts). No IP address, and no text of earlier turns (only their count).
- **Where data goes.** Questions and tool results go to Google (Groq is used only by the offline evals); Chrome's voice input sends audio to Google.

**Not built, on purpose:** Turnstile and a daily per-user cap. Rate limits do not stop rotation of accounts; the kill
switch is the backstop.

## 8. Known limits and next steps

- **Screening, not valuation.** No construction cost, gate count, terminal area or non-airline revenue.
- **Small airports score high on percentiles** (BGR 81 vs BOS 31); the size prior (10%) is a weak counterweight. Each
  row shows its place inside its hub class and its added boardings, and `prizeNote` states the size gap.
- **Judgement, no backtest.** Weights, the airside thresholds and the multipliers are stated as judgement; 4.8 shows
  which results depend on them.
- **Seed list is short:** 19 airports; recent projects are known for 12, the ones that were checked, and the other
  390 airports are unchecked. The agent says so with these counts. The x0.70 is flat whatever the size of the project:
  three new gates (ORF) cut a score as much as a new 40-gate terminal (MCI). What counts as "capacity" is a judgement
  (gates and terminals yes; DEN's checkpoints and SEA's lounge floors no): [docs/scoring.md](docs/scoring.md#seed-list).
- **Proxies.** Unmet demand is an upper bound that includes weak demand, not only capacity. Delay data covers reporting
  carriers and cannot separate the runway from weather exactly; SFO's airside flag is not applied because it fails
  outside the 2026 runway closure, by 0.36 points on six winter months. Carrier mix uses the operating airline, so
  regional partners hide some concentration.
- **The number guard checks values, not units or meaning.** The audit log is best-effort.
- **Evaluation (sized by budget):** the assignment came with no API key or budget, so the evals run on my own free
  tiers. n = 3 per case for a and c on 8 cases (n = 1 for the core and red-team sets); the judge is an LLM
  that agreed with 9 of 12 hand labels (2 of the 3 misses are Hebrew answers it failed). Model b failed the guard gate and did not finish the comparison (free daily quota). A production-scale plan (a held-out
  set of 100-200 cases, n = 5, a judge calibrated on 50+ labels) is in [docs/evals.md](docs/evals.md#scale-and-budget).
- **Known failure: a Hebrew follow-up on model a (core case cmp-H5, failed 2 of 2 runs).** Asked "and what about
  Boston?" after a Hebrew ranking, a first drafts an answer from memory with invented numbers. The number guard blocks
  the draft, a then calls the tools, and the reply the user gets is correct, but the two turns take 28-29 s. The prompt
  is unchanged on purpose: its hash belongs to the pre-registered run. The fix is a prompt change (next step 6).
- **Prompt changed once after the eval run (29 Nov): answer length only.** Live answers averaged about 2,000 characters,
  too long for a reader who also has the table. Rule R5 now targets about 400 tokens (was 900; a ranking up to about 700), R4 caps caveats at 2 short lines,
  and the model is told not to restate the table or the tools' sources and assumptions, which the page already shows (it still states its own assumptions, such as LA = LAX). The rule on numbers and
  the tools is unchanged. The six demo questions, asked on model a, came back 30-65% shorter with the same figures. The eval
  results above are from the earlier prompt (`bb0eed3f`) and have not been re-run on the new one.
- **One vendor in the live chain.** b was not eligible as a free-tier fallback, so the chain is a, c (both Gemini). A
  full Gemini outage gives data mode, not a model answer.
- **Data is a snapshot.** Each tool result carries its data dates; refreshing needs a rebuild.

**Next steps, in a regulated enterprise:**

1. **Model endpoint inside the company's VPC** (paid, no-training, with data residency), behind the same adapter.
2. **Server-side speech** with a contracted provider: no audio to a consumer browser service, consistent voices.
3. **NPV inputs:** construction cost benchmarks, airline yield and non-aeronautical revenue, so the score can become a
   return estimate.
4. **Gate and terminal-area data** (airport master plans, FAA ACIP), for a real capacity-per-passenger measure in place
   of the proxies.
5. **Fit the cut-offs:** 4.8 varies them one at a time; with project outcomes, replace the judgement values with fitted
   ones and vary them jointly.
6. **Fix the Hebrew follow-up (cmp-H5) in the prompt:** say in the Hebrew terms line that a follow-up needs a tool
   call before any number, then run compare8, core and red-team again on the new prompt hash, since no result of the
   old hash carries over. With it, **larger, repeated evals:** more cases, several runs per case on every set, a
   regression gate on every prompt or scoring change.
7. **Hardening:** a global daily cost cap, per-user quotas and a scheduled 30-day purge of the audit log.
8. **Extend the seed list** (other noise curfews and caps: BUR, SJC and DCA were looked at and not added, see docs/scoring.md; recent projects at small hubs and non-hubs), and re-date
   the SNA cap row when CY2026 totals are published.
