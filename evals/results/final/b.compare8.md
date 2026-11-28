# Eval results: model b

Prompt hash bb0eed3f. 1/5 passed. n = 1 run per case.

| Case | Answered by | Result | Failed checks | Tokens | s |
|---|---|---|---|---|---|
| cmp-A1 | none | FAIL | window | 4256 | 1.2 |
| cmp-A2 | groq:qwen/qwen3.8-27b | PASS | - | 10481 | 3.3 |
| cmp-A3 | none | FAIL | tools, facts, guard, window | 9218 | 2.5 |
| cmp-A4 | groq:qwen/qwen3.8-27b | FAIL | match | 10529 | 2.9 |
| cmp-F2 | none | FAIL | guard | 11562 | 5.0 |

- cmp-A1: the model did not answer (data mode); reply does not state a year or period
- cmp-A3: the model did not answer (data mode); expected get_route_mix to succeed; reply has no number equal to G8_ANC_2025.pct.2000 (14.3); unverified numbers: 58.4%, 8,893, 15,222, 54.1%, 62.2%, 11,240, 6.5%, 7.6%, 11,240, 10,493, 747, 6.6%, 6.5%, 0.7%, 62.9%, 64.4%, 55.4%, 33.9%, 58.4%, 62.9%, 62.9%, 64.4%, 55.4%; reply does not state a year or period
- cmp-A4: reply missing /proxy|proxies|no direct|cannot be (directly )?observed/
- cmp-F2: the model did not answer (data mode); unverified numbers: 31, 13.3%, 20.4%, 58.9, 42.0, 20.5M, 5.6M, 812,081, 5.6M, 0.3%, 0.1%
