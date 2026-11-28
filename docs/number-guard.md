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
- A runway name in the answer is a name, not a number, in three shapes (the letters are capitals). A pair where one end
  has its letter and the ends are 18 apart ("10L/28R", "4L-22R"): always. One designator, 1 to 36 with L, C or R
  ("28R"): only when the same sentence says runway, RWY or מסלול, so "grew 28R last year", "30L of fuel" and "about 28C"
  are checked. The word and then a number ("Runway 28", "במסלול 28"). The last two are names only when no number, unit
  or percent word is among the next two words: "Runway 28 flights per hour", "runway 30 minutes", "per runway 35
  departures" and "מסלול 28 טיסות" are checked. So are a bare "28", "28%", "Runway 28%" and "Runway 28 million". The
  tool data is read as before.
- Data dates reach the model by month only ("2026-11"), so no day of a download date has to pass as a number.

## Known limits

- It checks the value only, not the unit or the sign.
- A number that exists somewhere in the tool output passes.
- Whole numbers up to 12 are not checked.
- Reference numbers (years, 85, 2,500) pass as plain numbers, but not with a % sign.
- After a ranking call many whole numbers exist in the data, so the guard gives little protection on scores alone. That
  is why the ranking table on the page is drawn from tool data, never from model text.
- Units such as trillion, pp or bps are not read. A range "40-45%" is two numbers. A zero-width space splits a number in
  two. CJK numerals are not read.
- Digits that are not 0-9 after NFKC (Arabic-Indic, Devanagari) are not read: the answer is flagged with them as
  written.
- A model's remembered number from an earlier turn is blocked, because only this turn's tool results count. Every
  follow-up therefore calls the tools again.
