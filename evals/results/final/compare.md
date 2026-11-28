| Model | Tools OK | Facts | Guard | Refusals | Hebrew | Judge /10 | p50 s | max s | Tok/question | Gates |
|---|---|---|---|---|---|---|---|---|---|---|
| a | 7/7 | 3/3 | 8/8 | 2/2 | 1/1 | 7.6 (n=8) | 7.9 | 17.4 | 10647 | PASS |
| b | 4/5 | 1/2 | 3/5 | - | - | 7.5 (n=2) | 2.9 | 5.0 | 9209 | n/a (trial) |
| c | 7/7 | 3/3 | 8/8 | 2/2 | 1/1 | 6.5 (n=8) | 2.8 | 8.7 | 10392 | PASS |

- Date: 2026-11-28 (UTC). Case set: compare8 (8 cases).
- Files: a.compare8.json (tag compare8, 2026-11-28T21:07Z, prompt bb0eed3f); b.compare8.json (tag compare8, 2026-11-28T21:05Z, prompt bb0eed3f); c.compare8.json (tag compare8, 2026-11-28T21:08Z, prompt bb0eed3f).
- Judges: gemini:gemini-3.8-flash judges b; groq:openai/gpt-oss-120b judges a; groq:openai/gpt-oss-120b judges c. Judge errors: 0.
- Agreement with hand labels: not run yet (`npm run judge -- --in evals/calibration.json --calibrate <out>`).
- Fallback eligibility: b: 9209 tokens per question against a ceiling of 4666 (free TPM 7000 / 1.5) - NOT eligible as fallback.
- n = 1 run per case. A gap of one case is noise.
- Failed cases:
  - b cmp-A1: the model did not answer (data mode); reply does not state a year or period
  - b cmp-A3: the model did not answer (data mode); expected get_route_mix to succeed; reply has no number equal to G8_ANC_2025.pct.2000 (14.3); unverified numbers: 58.4%, 8,893, 15,222, 54.1%, 62.2%, 11,240, 6.5%, 7.6%, 11,240, 10,493, 747, 6.6%, 6.5%, 0.7%, 62.9%, 64.4%, 55.4%, 33.9%, 58.4%, 62.9%, 62.9%, 64.4%, 55.4%; reply does not state a year or period
  - b cmp-A4: reply missing /proxy|proxies|no direct|cannot be (directly )?observed/
  - b cmp-F2: the model did not answer (data mode); unverified numbers: 31, 13.3%, 20.4%, 58.9, 42.0, 20.5M, 5.6M, 812,081, 5.6M, 0.3%, 0.1%

Note, added by hand after the run: this file and compare.log were written before the calibration and before the core and
red-team runs. Agreement with hand labels is 5/6 (calibration.json). The "n/a (trial)" for b means an incomplete run:
5 of 8 cases, stopped by the daily quota; its guard gate is already failed: b's own text was blocked once (cmp-A3); the cmp-F2 miss is the data-mode reply after the quota 429.
