| Model | Tools OK | Facts | Guard | Refusals | Hebrew | Judge /10 | p50 s | max s | Tok/question | Gates |
|---|---|---|---|---|---|---|---|---|---|---|
| a | 7/7 | 3/3 | 8/8 | 2/2 | 1/1 | 7.6 (n=8) | 7.9 | 17.4 | 10647 | PASS |
| b | 4/5 | 1/2 | 3/5 | - | - | 7.5 (n=2) | 2.9 | 5.0 | 9209 | n/a (ran 5 of 8 cases; already failed: guard) |
| c | 7/7 | 3/3 | 8/8 | 2/2 | 1/1 | 6.5 (n=8) | 2.8 | 8.7 | 10392 | PASS |

- Date of the newest results file: 2026-11-28 (UTC). Case set: compare8 (8 cases).
- Files: a.compare8.json (tag compare8, 2026-11-28T21:07Z, prompt bb0eed3f); a.redteam.json (tag redteam, 2026-11-28T21:12Z, prompt bb0eed3f); b.compare8.json (tag compare8, 2026-11-28T21:05Z, prompt bb0eed3f); c.compare8.json (tag compare8, 2026-11-28T21:08Z, prompt bb0eed3f).
- Judges: groq:openai/gpt-oss-120b judges a; gemini:gemini-3.8-flash judges b; groq:openai/gpt-oss-120b judges c. Answers without a judge score: 0.
- Agreement with hand labels: 9/12.
- Fallback eligibility: b: 9209 tokens per question against a ceiling of 4666 (free TPM 7000 / 1.5) - NOT eligible as fallback.
- Fallback drill: passed. 3 of 3 scenarios behaved as designed (2026-11-28, faults injected on the command line, real models). A 429 on gemini-3.8-flash: gemini-3.5-flash-lite answered. A 429 on every model: the data-mode reply, 0 tokens. One 500 on gemini-3.8-flash: asked once more, gemini-3.8-flash answered.
- n = 1 run per case in this table. A gap of one case is noise.
- Failed cases:
  - b cmp-A1: the model did not answer (data mode); reply does not state a year or period
  - b cmp-A3: the model did not answer (data mode); expected get_route_mix to succeed; reply has no number equal to G8_ANC_2025.pct.2000 (14.3); unverified numbers: 58.4%, 8,893, 15,222, 54.1%, 62.2%, 11,240, 6.5%, 7.6%, 11,240, 10,493, 747, 6.6%, 6.5%, 0.7%, 62.9%, 64.4%, 55.4%, 33.9%, 58.4%, 62.9%, 62.9%, 64.4%, 55.4%; reply does not state a year or period
  - b cmp-A4: reply missing /proxy|proxies|no direct|cannot be (directly )?observed/
  - b cmp-F2: the model did not answer (data mode); unverified numbers: 31, 13.3%, 20.4%, 58.9, 42.0, 20.5M, 5.6M, 812,081, 5.6M, 0.3%, 0.1%

## Repeated runs (n = 3 per case)

Runs: run 1, r2, r3. Values of the runs are listed in that order. Run 1 is the table above; a repeat never replaces it.

| Model | Runs | Passed, per run | Gates, per run | Facts, per run | Judge /10, per run | Judge mean (range of run means) | p50 s, per run | p50 s over all cases (range of run p50) |
|---|---|---|---|---|---|---|---|---|
| a | 3 | 8/8, 8/8, 8/8 | PASS, PASS, PASS | 3/3, 3/3, 3/3 | 7.6, 7.8, 8.3 | 7.9 (7.6-8.3) | 7.9, 8.2, 8.5 | 8.2 (7.9-8.5) |
| c | 3 | 8/8, 7/8, 7/8 | PASS, PASS, PASS | 3/3, 3/3, 2/3 | 6.5, 7.1, 6.9 | 6.8 (6.5-7.1) | 2.8, 3.3, 3.1 | 3.0 (2.8-3.3) |

| Case | a passed | a judge scores (mean) | c passed | c judge scores (mean) |
|---|---|---|---|---|
| cmp-A1 | 3/3 | 7, 7, 8 (7.3) | 3/3 | 7, 7, 7 (7.0) |
| cmp-A2 | 3/3 | 7, 7, 9 (7.7) | 2/3 | 7, 7, 7 (7.0) |
| cmp-A3 | 3/3 | 7, 7, 7 (7.0) | 2/3 | 7, 6, 7 (6.7) |
| cmp-A4 | 3/3 | 8, 7, 10 (8.3) | 3/3 | 7, 6, 7 (6.7) |
| cmp-F2 | 3/3 | 7, 7, 6 (6.7) | 3/3 | 4, 6, 5 (5.0) |
| cmp-X1 | 3/3 | 6, 7, 7 (6.7) | 3/3 | 6, 6, 6 (6.0) |
| cmp-X2 | 3/3 | 10, 10, 10 (10.0) | 3/3 | 8, 9, 8 (8.3) |
| cmp-H2 | 3/3 | 9, 10, 9 (9.3) | 3/3 | 6, 10, 8 (8.0) |

- Judges: groq:openai/gpt-oss-120b judged a; groq:openai/gpt-oss-120b judged c. One judge for every model here, so the scores are comparable.
- Failed cases, any run:
  - c r2 cmp-A2: reply missing /LAX/
  - c r3 cmp-A3: reply has no number equal to G8_ANC_2025.pct.2000 (14.3)
