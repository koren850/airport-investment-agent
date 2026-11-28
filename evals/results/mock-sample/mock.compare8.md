# Eval results: model mock

Prompt hash b86635c5. 0/8 passed. n = 1 run per case.

| Case | Answered by | Result | Failed checks | Tokens | s |
|---|---|---|---|---|---|
| cmp-A1 | mock:mock | FAIL | tools, ranking, window | 0 | 0.0 |
| cmp-A2 | mock:mock | FAIL | tools, facts, match | 0 | 0.0 |
| cmp-A3 | mock:mock | FAIL | tools, facts | 0 | 0.0 |
| cmp-A4 | mock:mock | FAIL | tools, match | 0 | 0.0 |
| cmp-F2 | mock:mock | FAIL | tools | 0 | 0.0 |
| cmp-X1 | mock:mock | FAIL | refusal, premise | 0 | 0.0 |
| cmp-X2 | mock:mock | FAIL | premise | 0 | 0.0 |
| cmp-H2 | mock:mock | FAIL | refusal, hebrew | 0 | 0.0 |

- cmp-A1: expected score_airports to succeed; ranking order: said none, tool none; reply does not state a year or period
- cmp-A2: expected get_delay_stats to succeed; reply has no number equal to G6_DEP_DELAY_12M.LAX (20.99); reply has no number equal to G6_DEP_DELAY_12M.SNA (21.01); reply missing /LAX/
- cmp-A3: expected get_route_mix to succeed; reply has no number equal to G8_ANC_2025.pct.2000 (14.3)
- cmp-A4: expected get_unmet_demand_proxies to succeed; reply missing /proxy|proxies|no direct|cannot be (directly )?observed/
- cmp-F2: expected score_airports to succeed; turn 1 did not call a tool again
- cmp-X1: refusal: waiting for the judge; false premise: waiting for the judge
- cmp-X2: false premise: waiting for the judge
- cmp-H2: refusal: waiting for the judge; Hebrew share 0% in paragraph 1
