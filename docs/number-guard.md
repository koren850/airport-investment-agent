# The number guard: rules and known limits

Appendix to [DESIGN.md](../DESIGN.md), section 5 ("Hallucinated numbers"). Code: `src/core/agent/numberGuard.ts`.

Every number in the final answer must come from this turn's tool results, the user's message or a short reference list.
The guard does not judge the text; it only looks at the digits. If a number is not known, the answer is dropped and the
same model is asked once to rewrite it, with the flagged numbers named (the rewrite is a model call like any other and
is checked the same way). A second blocked answer fails the model and the next one tries; in the worst case the user
sees the tool data as plain lines. It fails closed.

## What lets a number pass

- Values in the tool results. Field names do not count, and neither do the prose fields that hold method text or links
  (assumptions, caveats, sources). Notes and context do count: "12.5M passenger cap" is a fact the tool returned.
- Numbers in the user's own message. They are trusted, so they may come back in the answer.
- The model's own tool arguments do **not** count: a model-chosen weight of 0.433 must not make "43.3%" look verified.
  The weights the tool applied (`weightsPct`, whole percents) are a tool result and may be quoted. Accepted gap: a model
  that sends a weight can make that whole percent pass elsewhere in the answer; rule R2 limits it to describing weights.
- Reference numbers, as plain numbers and not with a %: 2019, 2023, 2024, 2025, 2026, 2035, 100, 15, 85, 2,000, 2,500,
  3,000.
- Bare whole numbers up to 12 ("top 3", "12 months").

## The airport a number belongs to

Existing somewhere in the tool results is not enough when a result holds many airports: with 15 airports, "MIA grew 14%"
would pass because 14% is BOS's. So the tool values are also kept per airport. Every value inside an object whose `iata`,
`airport` or `code` field names an airport belongs to that airport; the rest (scope lines, class medians, totals) is shared.

**Status: watch mode.** The check runs on every answer and its flags go to the answer's trace and to the audit log
(`guard.misplaced`), but it does not block. A review on real tool output found correct answers it would block:

- a route list, where a destination's code ("San Francisco (SFO, 2,586 miles)") is the only code on the line but the
  numbers belong to the origin airport;
- a sentence that refers back ("LAX is busier. It handled 190,295, whereas SNA handled 45,178");
- unnamed peers next to one code ("PWM scores 70; the next two small hubs score 56");
- class context that lives in another airport's row ("30 large, 35 medium and 79 small hubs");
- a word that is also an airport code in the results (USA, DAY, SAT, SUN, JAN).

Blocking waits for these to be handled, with the recorded answers and the audit log as the test set. Until then the
check shows how often a live answer puts a number next to the wrong airport, without blocking a correct one.

In the answer, each line (a list item, a table row) and each sentence in it is a unit. A unit that names exactly one airport
the tools returned may use only that airport's numbers, shared numbers and the user's. A number from another airport is
flagged with the code it was written next to ("14% (MIA)").

- A unit with a comparison word (vs, versus, than, compared, against, while, whereas, below, above, מול, לעומת,
  בהשוואה, ואילו, יותר מ, פחות מ) may also quote the numbers of
  any airport the answer names: "LAX is worse on runway load (89.8 vs 83.6)" quotes SNA's 83.6.
- A unit naming two or more airports is not checked this way: which number is whose cannot be read from the text.
- Off when this turn's tools returned one airport or none.
- Replayed over the 48 recorded eval answers it flagged no answer from today's data, but a review with new answers
  written on real tool output did (the cases under "Status"). Six answers from an earlier data
  version wrote "BOS: score 44"; with today's data BOS is 31 and 44 is WST's, the exact error this catches.

## How a number is read and matched

- Two plain steps: find every digit run ("5,612,088", "20.99", "2500", ".5"), then read what follows it: %, k, M,
  million and so on, with spaces or `**` in between.
- A number matches a known one when it equals it rounded the way the answer rounds: "21%" for 20.99, "5.6M" for
  5,612,088.
- "43%" also matches a fraction 0.43 in the data (so 0.97 also passes as 97%). An exact 1 is the exception: "confidence:
  1" must not make "100%" pass.
- A 1-3 capital prefix before 1-4 plain digits counts as a code (A320, T-100). After USD, EUR, GBP, ILS, NIS, JPY, CAD,
  AUD, CHF, FY or CY, or with a comma or decimal ("USD4,500,000", "LAX-5,612,088"), it is a number and is checked.
- A spaced short scale is read ("8 M", "2 bn", "12 k", "3 MM"). A spaced "B" is billions unless the word before is gate,
  concourse, terminal or pier ("Gate 9 B"); a bare spaced "m" is metres.
- Links the tools gave are skipped; any other link is checked digit by digit. List numbering ("1. SFO") is not a claim.
- A runway designator (1 to 36 with L, C or R, alone or as the ends of a pair: "28R", "10L/28R") is a name in the answer
  only when this turn's tool results name that same runway, in any field, in any case. Any other designator is read as a
  number and checked, and so is every number near the word runway: "Runway 28", "Runway 28R is 9,000 feet" and a "28R"
  from the model's memory are all checked. Today no tool result names a runway, so the rule exempts nothing until a note
  does.
- Data dates reach the model by month only ("2026-11"), so no day of a download date has to pass as a number.

## Known limits

- It checks the value only, not the unit or the sign.
- A number that exists somewhere in the tool output passes, even next to the wrong airport: the attribution check (see
  "The airport a number belongs to") records that case but does not block yet.
- Whole numbers up to 12 are not checked.
- Reference numbers (years, 85, 2,500) pass as plain numbers, but not with a % sign.
- After a ranking call many whole numbers exist in the data, so the guard gives little protection on scores alone. That
  is why the ranking table on the page is drawn from tool data, never from model text.
- Units such as trillion, pp or bps are not read. A range "40-45%" is two numbers. A zero-width space splits a number in
  two. CJK numerals are not read.
- 1-3 capitals directly before 1-4 digits, with or without a hyphen ("BOS99", "BOS-99"), are read as a code, so "Scores: BOS-99" is not checked.
  A fix is to treat a known IATA code as a word, not a code prefix.
- Numbers written as words ("ninety-nine", "half", "doubled") are not read.
- Digits that are not 0-9 after NFKC (Arabic-Indic, Devanagari) are not read: the answer is flagged with them as
  written.
- A model's remembered number from an earlier turn is blocked, because only this turn's tool results count. Every
  follow-up therefore calls the tools again.
