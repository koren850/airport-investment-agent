# Scoring: seed list, worked examples, the four questions and sensitivity

Appendix to [DESIGN.md](../DESIGN.md), section 4. The formula, the weights, the flag table and the verdict rules are in
DESIGN.md; this file holds the detail behind them, and the two sensitivity tables.

## Seed list

**Verified facts only.** Caps, curfews, slots and recent projects come from a small hand-made seed list. Each row has a
`verified` field. An unverified row still produces a flag and text ("reported, not verified"), but its factor is
**1.0**. An unchecked claim can inform the reader; it cannot move a ranking.

**Today's state, plainly:** the list has 24 rows on 19 airports, and **all 24 are verified against a primary source** (each
was read at its `sourceUrl` on 28 Nov 2026):

| Airport | Fact | Value | Primary source |
|---|---|---|---|
| SNA | passenger cap | 11,369,865 total passengers in 2025 against the 12.2M cap in force 2026-2030 = **93.2%**, so `cap_near` | John Wayne Airport, key provisions of the Settlement Agreement; December 2025 statistics (https://www.ocair.com/news/2026/01/22/statistics-december-2025) |
| SNA | curfew | commercial departures prohibited 22:00-07:00, commercial arrivals 23:00-07:00; on Sundays both until 08:00 | John Wayne Airport, access and noise |
| BOS | recent project | Terminal E, four new gates, completed summer 2023 | Massport newsroom |
| LGA | recent project | new Terminal C opened June 2022, "completed in 2024" (year only) | Port Authority of NY and NJ, press release, 21 Oct 2025 |
| SLC | recent project | final section of Concourse B-east (seven gates) opened 27 Oct 2026 | Salt Lake City Dept of Airports, press release, 24 Oct 2026 |
| MCI | recent project | new single terminal, 40 gates, opened 28 Feb 2023 | Kansas City Aviation Dept, news release |
| PIT | recent project | new landside terminal opened 18 Nov 2025 | Blue Sky News, the airport's own news site |
| PDX | recent project | new main terminal started opening 14 Aug 2024 | Port of Portland newsroom |
| DEN | note (no factor) | Great Hall: East Security Checkpoint (17 lanes) opened 5 Aug 2025, West in Feb 2024; processing capacity, not gates | Denver International Airport, press release |
| MCO | recent project | new wing of Terminal C opened (release of 1 Jul 2026); Terminal C itself opened in 2022 | Greater Orlando Aviation Authority, press release |
| IAD | recent project | Concourse E, 14 new gates, in service from 10 Nov 2026 | Metropolitan Washington Airports Authority, news |
| ORF | recent project | three-gate expansion of Concourse A opened (release of 17 Apr 2026) | Norfolk Airport Authority, press release |
| BNA | recent project | Concourse D extension, five new gates, open as of the page's date stamp, 8 Jul 2025 | Nashville airport news page |
| SAN | recent project | first phase of the new Terminal 1 opened (release of 23 Sep 2025) | San Diego County Regional Airport Authority, news |
| CLT | recent project | Concourse A Expansion Phase II, 10 new gates, opened 17 Sep 2024 | Charlotte Douglas International Airport, news |
| JFK, LGA, DCA | slot control | "The FAA uses runway slots to limit scheduled air traffic at certain capacity constrained airports", and names these three | FAA Slot Administration |
| DAL | gate cap | federal law: gates for passenger service at Love Field "shall not exceed a maximum of 20 gates"; the airport has 20 today (city master plan briefing, 20 Aug 2025: "Limited to 20 gates with demand outpacing original forecasts"), so every permitted gate is in use: `gateCap`, scored as `cap_near` | Wright Amendment Reform Act of 2006, Public Law 109-352, section 5(a) (govinfo.gov); City of Dallas, Love Field Master Plan briefing |
| LGB | slot control (city) | Municipal Code chapter 16.43: 58 air carrier flight slots a day, 41 permanent and 17 supplemental; no slot added for noise year 2024-2025, when carriers averaged 47 flights a day: 47 of 58 slots used (81%) | City of Long Beach, memo of 9 Dec 2025, "Air Carrier Noise Budget - Noise Year 2024-2025" |
| LGB | curfew | "All airline operations must be scheduled between 7am-10pm"; 22:00-23:00 excused for weather, air traffic or mechanical delays; fined after 23:00 | Long Beach Airport, noise abatement FAQ |
| SAN | curfew | "a nighttime noise curfew that prohibits departures between 11:30 p.m. and 6:30 a.m." | San Diego County Regional Airport Authority, aircraft noise page |
| SFO | note (no factor) | parallel runways 750 ft apart: about 45 arrivals an hour, about 36 in low visibility | SFO, runway constraints |
| SFO | note (no factor) | Runway 1 Right closed from 30 Mar 2026, reopening expected by 29 Sep 2026; with a new FAA arrival procedure arrivals fell from a maximum of 54 to 36 an hour (45-48 expected after) | SFO press release, 16 Sep 2026 |

So seed-list facts now move 17 scores: DAL 35 to 26, LGB 31 to 21, BNA 63 to 44, CLT 45 to 31, SAN 43 to 27, SNA 43 to 29, JFK 62 to 46, BOS 44 to 31, LGA 36 to 19, DCA 24 to 18, MCO 66 to 46, IAD 64 to 45, SLC 52 to 36, ORF 66 to 47, PDX 65 to 45, PIT 56 to 39, MCI 44 to 30. A test pins
exactly this set, and another shows that the same rows marked unverified change nothing. The facts live in code
(`src/core/data/context.ts`), not in the database.

**Coverage is stated, not implied.** Recent projects are known for 12 airports (BOS, LGA, SLC, MCI, PIT, PDX, MCO, IAD,
ORF, BNA, SAN, CLT). Nine of the 17 moves come through `recent_project` alone (BNA, CLT, MCO, IAD, SLC, ORF, PDX, PIT,
MCI); DAL moves by the 20-gate cap in federal law, LGB by city flight slots and night hours, SAN by a new terminal and
a departure curfew.

**Carrier concentration is counted once.** The top-airline share is already 15% of the base (carrier mix, inverted), so
`carrier_concentration` is a label, not a multiplier. It was x0.90 before; removing it raised the 19 flagged hubs by 3
to 6 points (DFW 55 to 61, ATL 47 to 53, ANC 31 to 34).

**Recent projects: the rule.** A row counts new gates or a new terminal, not a checkpoint, a lounge, a garage or a
renovation. `projectYear` is a year, so the source must give the opening year, in a sentence or as the date stamp of a
release that says the project is open (BNA, CLT, MCO, ORF, SAN). The factor is a flat x0.70 whatever the size: three gates at
ORF count like a 40-gate terminal at MCI. That is a limit of the screen, stated in DESIGN.md section 8.

**Recent projects: what was checked.** `recent_project` applies for 3 years after the opening year the source states
(2023 or later, today). The rows above come from a check of the large and medium hubs at the top of the national
ranking, each on the airport's own site. Checked with nothing found that opened since 2022: RDU, SJU, DJT, IND, BOI,
RIC, MIA (RSW and CHS could not be read on the airport's site, so they are unknown, not clear). SEA's C Concourse
expansion (June 2026) added lounge and dining floors and no gates, so it is not counted. DEN's new security checkpoints
(2024 and 2025) are processing capacity, not gates or a terminal, so they are a note with no factor and DEN stays at 73.
Every other airport is **not checked**: the ranking says in one line that recent
projects are known for 12 airports, so a missing flag is never read as "nothing opened".

**The SNA cap is the one in force now.** The cap is stepped: 11.8M through 2025, then 12.2M for 2026-2030, or 12.5M only
if 11.21M was served in 2021-2025 and mitigation conditions are met. A forward-looking screen should use the cap that
binds from here on, so the row divides the latest full year of traffic (2025) by 12.2M, the 2026-2030 level that holds
whether or not the conditions for 12.5M are met: 0.932, `cap_near` (x0.75). Against 12.5M it would be 0.91, the same
flag. Against the 2025 cap (11.8M) it was 0.96, which would have been `cap_binds` (x0.50); that is the past, and the
note in the tool result states all three. When CY2026 passenger totals are published the numerator should move to 2026.

**ORD, LAX, EWR and SFO are not slot-controlled.** The same FAA page names them only as airports with "a formal schedule
review and approval process" (schedule-facilitated), so they get no flag.

A single verified legal flag at 0.75 (`slot_controlled`, or `cap_near`) is enough for the verdict "constrained by law":
the legal rule fires when the legal flags alone multiply to 0.75 or under, the others only under 0.75 (DESIGN.md 4.5).
JFK is the live case: `slot_controlled` alone takes it from 62 to 46 and it reads "Constrained by law", not "Low
priority". A curfew alone (0.90) does not reach it, also next to a larger cut of another kind: SAN has a new terminal
(x0.70) and a departure curfew (x0.90), score 27, and reads "Capacity just added", because the curfew is not what
holds it back.

**A gate cap is weaker than a passenger cap (DAL).** Federal law fixes Dallas Love Field at 20 gates and the airport
has 20, so no gate can be added. That is the seed fact `gateCap`, and it gives `cap_near` (x0.75), not `cap_binds`
(x0.50): 35 to 26, "Constrained by law". The reason is the difference from SNA. SNA's cap is on passengers, the thing
the score forecasts, and SNA is at 93.2% of it: growth itself stops at the cap. DAL's cap is on gates, and passengers
are not capped: the city's own briefing forecasts more boardings through the same 20 gates (10.4M in 2025, 11.7M in
2035) and plans terminal work inside them. So the flag says "no gate can be added", not "no growth", and it is scored
like a passenger cap that is near, one flag meaning for both.

**A local slot limit counts like an FAA one (LGB).** Long Beach's noise ordinance allocates a fixed number of daily
air carrier flight slots (58 today, never under 41) and requires airline flights to be scheduled between 07:00 and
22:00: `slot_controlled` and `curfew`, 0.75 x 0.90 = 0.675, 31 to 21. The slots are not full: airlines averaged 47
flights a day against 58 slots (81%) in noise year 2024-2025, so the limit is the ceiling on growth, not on today.

**Looked at and not added.** BUR's night curfew is voluntary, and SJC's (23:30-06:30) is noise-based: jets at or under
a noise level may fly in those hours, so neither is a ban on scheduled flights. DCA's perimeter rule limits distance,
not volume. None of them is a row.

The airside thresholds were set after looking at the data: 6.0 minutes is twice the large-hub median (3.0) and 25% is
just above the large-hub median (22.5%). That is a judgement and it is stated as one.

## Verdict rules in words

Rules 2-5 in words: if constraints remove more than a quarter of the score, the fix is not the terminal. A legal limit
is the one exception to "more than": it decides when the legal flags alone multiply to 0.75 or under, so a single
verified x0.75 legal flag (slots, or a cap at 85-95%) reads "constrained by law" and not Watchlist or Low priority. **Airside comes before law.** LGA and DCA have
both `airside_delay` and `slot_controlled` (0.70 x 0.75 = 0.525) and read "airside": rule 2 is first, and the delay is
the larger cut. The slot flag is still listed on the row. The verdict text follows the *kind* of problem, so an airport
held back by a curfew never reads "airside". Airside airports are flagged, not ranked as terminal plays, because public
data has no runway-capacity figure.

## Worked example: Bangor (BGR), score 81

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
forecast adds about 103,000 boardings by 2035.

## Worked contrasts

Three contrasts to the Bangor example show the multiplier at work:

- **ORD** has a base of about 72, but 27.4% of arrivals are late with 8.1 NAS minutes per arrival (large-hub median
  3.0). `airside_delay` applies (x0.70), the score is **50**, and the verdict is "airside, not terminal". Demand is
  real; the terminal is not what limits it.
- **SFO** shows the temporary-event rule. Over the 12 months arrivals are late 34.9% of the time with 11.0 NAS minutes,
  so the airside test passes. But six of those months fall in the 2026 runway closure. In the other six (Oct 2025 - Mar
  2026) arrivals were late 24.64% of the time with 7.14 NAS minutes: the NAS test (6.0) is still met, the rate test
  (25%) fails by 0.36 points. The rule: a flag must describe a lasting condition, so when the test passes only with a
  known temporary event in the window, the flag is listed as `airside_event` and its factor is 1. SFO scores **60**
  ("Watchlist"); the full window alone would give 42 ("airside"). Read it with care, which is why the flag stays
  visible: the margin is thin, the six outside months are all winter and all before the closure, the data starts in
  Oct 2025 so there is no same-season baseline, and the event is not fully temporary, since SFO expects 45-48 arrivals
  an hour after reopening against 54 before. At a 20% rate threshold the flag applies again (see the
  cut-off table below). An event that covers the whole window is treated the same way: with no month outside it, nothing
  shows a lasting limit.
- **SNA** has a base of about 50. Its 2025 traffic is 93.2% of the legal passenger cap in force for 2026-2030
  (`cap_near`, x0.75), it has a night curfew (x0.90) and a 5,700 ft runway (`short_runway`, x0.85). All three are live:
  0.75 x 0.90 x 0.85 = 0.574, the score is **29**, and the verdict is "Constrained by law (cap, curfew or slots): not a
  terminal play". Demand is real here too; a law, not the building, limits it. A test pins this, and pins that the same
  rows marked unverified would leave only the short runway (0.85, score 43).

## The four example questions

**New England.** The question asks for a ranking, so it gets the deterministic score. Today BGR (81) and PWM (70) are
the Strong candidates, and BOS is flagged airside.

**Congestion (LAX vs SNA).**
- The index is 0-100: 50% delay block (departure and arrival lateness, taxi-out, NAS delay), 25% commercial operations
  per runway, 25% load factor. Each is a percentile among the 65 large and medium hubs.
- Delay alone ties: 20.99% of LAX departures and 21.01% of SNA departures are 15 or more minutes late. The tool says so
  itself: any two delay rates less than 0.5 points apart are returned in `ties` with the text "a tie", so the model
  cannot call one airport better on a 0.02-point gap. Ties are pairwise, not transitive: A tied with B and B with C does
  not make A tied with C. Runway load and full planes separate them: index 64 vs 50.
- For 2 to 5 airports the tool also returns `pairs`: the gap between every two of them, already subtracted (departures
  late, arrivals late, the index), each with a tie flag under the same 0.5-point rule, and the airports of the pair
  that have a temporary event in the window. The model quotes the gap and
  needs no `calculate` step for it: the comparison is 2 model calls, not 4.
- Caps and curfews are shown next to the index, never mixed into it. A percentile and a legal ratio do not add. For SNA
  the verified cap (2025 traffic is 93.2% of the 2026-2030 cap) and curfew appear in `context`.

**Long-haul (ANC).**
- "Long-haul" has no single definition, so the tool uses scheduled passenger segments (BTS T-100 class F, domestic and
  international, 2025) and 2,500 miles by default. That is close to the 4,000 km Eurocontrol uses and fits the 500-mile
  bands of the serving table.
- ANC: 14.3% at 2,000 mi, 10.1% at 2,500 mi, 2.8% at 3,000 mi. By passengers it is 21.3%. Over all four T-100 classes
  (adding all-cargo flights, scheduled and non-scheduled, and non-scheduled passenger charters) it is 43.1%.

**Unmet demand (SFO).**
- Unmet demand cannot be observed. The four proxies are: (1) peer gap, an upper bound of about 2.63M boardings (what SFO
  would carry had it grown like its class median since 2019); (2) fullness, load factor and months at 85% or more; (3)
  supply, departures and seats vs 2019 against the class median; (4) delay, arrivals late and NAS minutes against the
  class median, by month.
- For SFO the signals do not all point one way. Departures are down 11% vs 2019 (class median -2.4%), and arrival delay
  is 34.9% against a 22.5% median, rising from April 2026. But planes are not unusually full (load factor 82.3% against
  a class median of 81%, 1 of 12 months at 85% or more), so the 2025 data does not show a seat-limited airport.
- The top of the range is the shortfall against the median large hub's recovery, not a hard bound: an airport that
  recovered like a faster peer would show a larger gap. It mixes weak demand with missing capacity.
- That rise has a known, temporary cause: Runway 1 Right was closed from 30 Mar 2026 and arrivals were cut from 54 to 36
  an hour. The tool returns `delay.temporaryEvent` with both figures (34.86% over the full window, 24.64% in the six
  months outside the event), so the "why" names the closure and does not read the 12-month delay as a lasting limit.
- "Why" is answered only from what a tool states. If no flag or note gives a cause, the agent says the data does not
  show it.
- A point estimate would be false precision, which is why the tool returns a range.

## Sensitivity: what is stable and what moves

The weights are judgement, so is the ranking an artefact of them? `npm run sensitivity` (`scripts/sensitivity.ts`; pure
scoring, no model) re-ranks New England and the national small and medium hubs under five other weight sets. The table
is the script's output: a test re-runs the script on `data/serving.sqlite` and fails if the table here differs, and
another pins the base set to `WEIGHTS` in `config.ts`. The summary is in DESIGN.md 4.8.

<!-- sensitivity:start -->
| Weights | New England top 5 | NE tau | NE top-5 | Small hubs tau | Small top-5 | Medium hubs tau | Medium top-5 |
|---|---|---|---|---|---|---|---|
| base (30/30/15/15/10) | BGR 81, PWM 70, MVY 59, BTV 56, HVN 56 | - | - | - | - | - | - |
| growth-heavy (45/25/10/10/10) | BGR 79, PWM 66, HVN 63, MVY 60, ORH 54 | 0.88 | 4/5 | 0.84 | 3/5 | 0.90 | 4/5 |
| pressure-heavy (20/45/15/10/10) | BGR 82, PWM 71, HVN 59, BTV 59, BDL 57 | 0.90 | 4/5 | 0.90 | 5/5 | 0.93 | 4/5 |
| scale-heavy (25/25/30/10/10) | BGR 83, PWM 67, PVD 59, MVY 58, ORH 57 | 0.74 | 3/5 | 0.74 | 4/5 | 0.77 | 4/5 |
| equal (20/20/20/20/20) | BGR 79, PWM 70, BDL 60, MVY 58, BTV 57 | 0.83 | 4/5 | 0.78 | 5/5 | 0.90 | 5/5 |
| no size prior (renormalised) | BGR 87, PWM 71, MVY 62, ORH 57, HVN 57 | 0.91 | 4/5 | 1.00 | 5/5 | 0.98 | 5/5 |

Airports ranked: New England 16, small hubs 79, medium hubs 35. tau = Kendall tau-b of the full ranking vs base, on unrounded scores (so ties in the rounded score do not count as order); top-5 = how many of the base top 5 stay in the top 5. Places are decided on unrounded scores, so two airports shown with the same score are still in a fixed order.
<!-- sensitivity:end -->

What is stable: BGR is first and PWM second in New England under every set. Among medium hubs RDU and SJU take the top
two in all six sets (DJT is third in four). Rank correlation with the base stays between 0.74 and 1.00. In New England,
where hub classes are mixed, removing the size prior still leaves tau at 0.91, so the prior is not what drives the order
there. (Inside one hub class the prior is a constant, so the small and medium results say almost nothing about it. The
medium-hub 0.98 comes from the airports with a multiplier under 1: the multiplier scales the constant as well, so
without the prior they change places with close neighbours.)

What moves: places 3 to 5 in New England. Which of MVY, BDL, BTV, HVN, ORH or PVD takes them depends on the weights, and
places 3 to 8 sit within about 5 points of each other. Among small hubs TYS leads when pressure or scale is weighted up,
GRR under equal weights, and ILM otherwise. So read the top of a list as a tier, not a strict order; the 30/30 emphasis
on growth and pressure is a stated thesis, not a fitted value.

**The cut-offs are judgement too.** The same script moves each one alone (`CUTOFF_SETS`, each read from `config.ts`):
the x0.70 flags and the x0.75 flags by a fifth either way, the two airside thresholds by a fifth, the verdict limits by
5 points. The table is pinned by the same test.

<!-- cutoffs:start -->
| Cut-off varied | Value | Top 10: replaced | Top 10: new verdict | NE top 3: replaced | NE top 3: new verdict | Large and medium hubs with a new verdict |
|---|---|---|---|---|---|---|
| x0.70 flags (airside_delay, recent_project) | 0.56 | 0/10 | 0/10 | 0/3 | 0/3 | 0/65 |
| x0.70 flags (airside_delay, recent_project) | 0.84 | 0/10 | 0/10 | 0/3 | 0/3 | 11/65 |
| x0.75 flags (cap_near, slot_controlled) | 0.60 | 0/10 | 0/10 | 0/3 | 0/3 | 0/65 |
| x0.75 flags (cap_near, slot_controlled) | 0.90 | 0/10 | 0/10 | 0/3 | 0/3 | 3/65 |
| airside: NAS delay minutes per arrival | 4.8 | 1/10 | 1/10 | 0/3 | 0/3 | 3/65 |
| airside: NAS delay minutes per arrival | 7.2 | 0/10 | 0/10 | 0/3 | 0/3 | 2/65 |
| airside: share of arrivals late | 20% | 0/10 | 0/10 | 0/3 | 0/3 | 2/65 |
| airside: share of arrivals late | 30% | 1/10 | 0/10 | 0/3 | 0/3 | 4/65 |
| verdict limits (Strong / Watchlist) | 60 / 45 | 0/10 | 0/10 | 0/3 | 0/3 | 7/65 |
| verdict limits (Strong / Watchlist) | 70 / 55 | 0/10 | 5/10 | 0/3 | 0/3 | 13/65 |

Base: x0.70 and x0.75 multipliers, airside test 6.0 NAS minutes and 25% of arrivals late, verdict limits 65 / 50; production weights. Top 10 = the 65 large and medium hubs ranked together (RDU, SJU, DEN, DJT, CHS, RSW, IND, BOI, RIC, MIA); NE top 3 = New England, all hub classes (BGR, PWM, MVY). replaced = base members that leave the list; new verdict = base members whose verdict text changes. Places are decided on unrounded scores.
<!-- cutoffs:end -->

"Top 10" is the 65 large and medium hubs ranked together, the classes the flags act on. The New England top 3 never
changes, and no multiplier change touches the top 10, because none of its members carries a flag. The top 10 loses one
member in two cases: at 4.8 NAS minutes DJT turns airside (JAX enters), and at 30% late ORD is no longer airside and
enters (MIA leaves). The verdict limits change labels only: at 70 / 55 five of the top 10 (RSW, IND, BOI, RIC, MIA)
read "Watchlist" in place of "Strong candidate"; at 60 / 45 no top-10 label changes. At x0.84 eleven flagged hubs leave
"Capacity just added" or "airside"; at x0.90 JFK is no longer "constrained by law". So a verdict within 5 points of a
limit, or an airside flag near a threshold, is a close call and should be read as one.

## Why Bangor beats Boston

Scores are percentiles within the FAA hub class, so BGR (a non-hub) is one of the top-scoring non-hubs in the country
(`classRank` 2 of the 254 non-hubs that have a score: only TVC, at 84, scores higher; 258 are in the class and four lack
the data to be ranked) and BOS (a large hub, `classRank` 25 of 30) is compared only with other large hubs. BOS is held back by airside delay: its base is 63.5, but `airside_delay`
(x0.70) and the Terminal E gates opened in 2023 (`recent_project`, x0.70) take the score to 31 and the verdict to
"airside, not terminal". Even without the multiplier BGR (base 81.4) would lead. This is not a claim that Bangor is the
bigger prize, and the tool result carries that as data: `classRank` and `classSize` on every row, `topByClass` (the
best three terminal candidates of each hub class) when classes are mixed, and `prizeNote`, which for New England reads
"BGR leads on score (81); its absolute prize is smaller: +103,055 boardings by 2035 vs BOS +5,612,088, the largest in
this list". Ticket size stays the investor's choice. For a fund that only does large tickets I would filter to large and medium hubs and rank only those.
The tool already supports this as `minHub: "M"` (a floor, so it keeps L and M); I would also make added boardings the
default sort, since a class-relative percentile says where demand is outgrowing a building, not how much money it is.
