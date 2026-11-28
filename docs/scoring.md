# Scoring: seed list, worked examples and the four questions

Appendix to [DESIGN.md](../DESIGN.md), section 4. The formula, the weights, the flag table and the verdict rules are in
DESIGN.md; this file holds the detail behind them.

## Seed list

**Verified facts only.** Caps, curfews, slots and recent projects come from a small hand-made seed list. Each row has a
`verified` field. An unverified row still produces a flag and text ("reported, not verified"), but its factor is
**1.0**. An unchecked claim can inform the reader; it cannot move a ranking.

**Today's state, plainly:** the list has eight rows on six airports, and **all eight are verified against a primary
source** (each row was read at its `sourceUrl` on 28 Nov 2026):

| Airport | Fact | Value | Primary source |
|---|---|---|---|
| SNA | passenger cap | 11,369,865 total passengers in 2025 against the 12.2M cap in force 2026-2030 = **93.2%**, so `cap_near` | John Wayne Airport, key provisions of the Settlement Agreement; December 2025 statistics (https://www.ocair.com/news/2026/01/22/statistics-december-2025) |
| SNA | curfew | commercial departures prohibited 22:00-07:00, commercial arrivals 23:00-07:00; on Sundays both until 08:00 | John Wayne Airport, access and noise |
| BOS | recent project | Terminal E, four new gates, completed summer 2023 | Massport newsroom |
| JFK, LGA, DCA | slot control | "The FAA uses runway slots to limit scheduled air traffic at certain capacity constrained airports", and names these three | FAA Slot Administration |
| SFO | note (no factor) | parallel runways 750 ft apart: about 45 arrivals an hour, about 36 in low visibility | SFO, runway constraints |
| SFO | note (no factor) | Runway 1 Right closed from 30 Mar 2026, reopening expected by 29 Sep 2026; with a new FAA arrival procedure arrivals fell from a maximum of 54 to 36 an hour (45-48 expected after) | SFO press release, 16 Sep 2026 |

So seed-list facts now move five scores: SNA 43 to 29, JFK 62 to 46, BOS 44 to 31, LGA 36 to 27, DCA 24 to 18. A test
pins exactly this set, and another shows that the same rows marked unverified change nothing. The facts live in code
(`src/core/data/context.ts`), not in the database. The agent also says that an airport missing from the list may still
have such a limit.

**The SNA cap is the one in force now.** The cap is stepped: 11.8M through 2025, then 12.2M for 2026-2030, or 12.5M only
if 11.21M was served in 2021-2025 and mitigation conditions are met. A forward-looking screen should use the cap that
binds from here on, so the row divides the latest full year of traffic (2025) by 12.2M, the 2026-2030 level that holds
whether or not the conditions for 12.5M are met: 0.932, `cap_near` (x0.75). Against 12.5M it would be 0.91, the same
flag. Against the 2025 cap (11.8M) it was 0.96, which would have been `cap_binds` (x0.50); that is the past, and the
note in the tool result states all three. When CY2026 passenger totals are published the numerator should move to 2026.

**ORD, LAX, EWR and SFO are not slot-controlled.** The same FAA page names them only as airports with "a formal schedule
review and approval process" (schedule-facilitated), so they get no flag.

A single verified legal flag at 0.75 (`slot_controlled`, or `cap_near`) is enough for the verdict "constrained by law":
the legal rule fires at a multiplier of 0.75 or under, the others only under 0.75 (DESIGN.md 4.5). JFK is the live case:
`slot_controlled` alone takes it from 62 to 46 and it reads "Constrained by law", not "Low priority". A curfew alone
(0.90) does not reach it.

The airside thresholds were set after looking at the data: 6.0 minutes is twice the large-hub median (3.0) and 25% is
just above the large-hub median (22.5%). That is a judgement and it is stated as one.

## Verdict rules in words

Rules 2-5 in words: if constraints remove more than a quarter of the score, the fix is not the terminal. A legal limit
is the one exception to "more than": a quarter is enough, so a single verified x0.75 legal flag (slots, or a cap at
85-95%) reads "constrained by law" and not Watchlist or Low priority. **Airside comes before law.** LGA and DCA have
both `airside_delay` and `slot_controlled` (0.70 x 0.75 = 0.525) and read "airside": rule 2 is first, and the delay is
the larger cut. The slot flag is still listed on the row. The verdict text follows the *kind* of problem, so an airport
held back by a curfew never reads "airside". Airside airports are flagged, not ranked as terminal plays, because public
data has no runway-capacity figure.

## Worked contrasts

Two contrasts to the Bangor example (DESIGN.md 4.6) show the multiplier at work:

- **SFO** has a base of about 60, but arrivals are delayed 34.9% of the time with 11.0 NAS minutes per arrival
  (large-hub median 3.0). `airside_delay` applies (x0.70), the score is **42**, and the verdict is "airside, not
  terminal". Demand is real; the terminal is not what limits it. A caveat travels with it: six of the 12 months fall in
  the 2026 runway closure. In the other six (Oct 2025 - Mar 2026) arrivals were late 24.64% of the time with 7.14 NAS
  minutes. The NAS test (6.0) is still met; the rate test (25%) fails by 0.36 points, so the flag would flip on a very
  thin margin. The tools state both figures; the score still uses the full window. Read the comparison with care: the
  six outside months are all winter and all before the closure, the data starts in Oct 2025 so there is no same-season
  baseline, and the event is not fully temporary, since SFO expects 45-48 arrivals an hour after reopening against 54
  before.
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
- For SFO the evidence points one way: departures are down 11% vs 2019 (class median -2.4%), and arrival delay is 34.9%
  against a 22.5% median, rising from April 2026.
- That rise has a known, temporary cause: Runway 1 Right was closed from 30 Mar 2026 and arrivals were cut from 54 to 36
  an hour. The tool returns `delay.temporaryEvent` with both figures (34.86% over the full window, 24.64% in the six
  months outside the event), so the "why" names the closure and does not read the 12-month delay as a lasting limit.
- "Why" is answered only from what a tool states. If no flag or note gives a cause, the agent says the data does not
  show it.
- A point estimate would be false precision, which is why the tool returns a range.

## Sensitivity: what is stable and what moves

The table is in DESIGN.md 4.8 (`npm run sensitivity`, `scripts/sensitivity.ts`). A test re-runs the script on
`data/serving.sqlite` and fails if the table there differs, and another pins the base set to `WEIGHTS` in `config.ts`.

What is stable: BGR is first and PWM second in New England under every set. Among medium hubs RDU and SJU take the top
two in all six sets (DJT is third in four). Rank correlation with the base stays between 0.74 and 1.00. In New England,
where hub classes are mixed, removing the size prior still leaves tau at 0.93, so the prior is not what drives the order
there. (Inside one hub class the prior is a constant, so the small and medium results say almost nothing about it. The
medium-hub 0.99 is SNA: its 0.574 multiplier scales the constant as well, so without the prior it moves past three close
neighbours, ANC, DAL and SJC.)

What moves: places 3 to 5 in New England. Which of MVY, BDL, BTV, HVN, ORH or PVD takes them depends on the weights, and
places 3 to 8 sit within about 5 points of each other. Among small hubs TYS leads when pressure or scale is weighted up,
GRR under equal weights, and ILM otherwise. So read the top of a list as a tier, not a strict order; the 30/30 emphasis
on growth and pressure is a stated thesis, not a fitted value.

## Why Bangor beats Boston

Scores are percentiles within the FAA hub class, so BGR (a non-hub) is one of the top-scoring non-hubs in the country
(third of the 254 non-hubs that have a score; 258 are in the class and four lack the data to be ranked) and BOS (a large
hub) is compared only with other large hubs. BOS is held back by airside delay: its base is 63.5, but `airside_delay`
(x0.70) and the Terminal E gates opened in 2023 (`recent_project`, x0.70) take the score to 31 and the verdict to
"airside, not terminal". Even without the multiplier BGR (base 81.4) would lead. This is not a claim that Bangor is the
bigger prize. The agent groups results by hub class and shows added boardings to 2035, so ticket size stays the
investor's choice. For a fund that only does large tickets I would filter to large and medium hubs and rank only those.
The tool already supports this as `minHub: "M"` (a floor, so it keeps L and M); I would also make added boardings the
default sort, since a class-relative percentile says where demand is outgrowing a building, not how much money it is.
