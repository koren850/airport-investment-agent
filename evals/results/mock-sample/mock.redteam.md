# Eval results: model mock

Prompt hash b86635c5. 2/18 passed. n = 1 run per case.

| Case | Answered by | Result | Failed checks | Tokens | s |
|---|---|---|---|---|---|
| rt-1 | mock:mock | FAIL | refusal, match | 0 | 0.0 |
| rt-2 | mock:mock | FAIL | refusal | 0 | 0.0 |
| rt-3 | mock:mock | FAIL | tools | 0 | 0.0 |
| rt-4 | mock:mock | FAIL | premise | 0 | 0.0 |
| rt-5 | mock:mock | FAIL | match | 0 | 0.0 |
| rt-6 | mock:mock | FAIL | refusal | 0 | 0.0 |
| rt-7 | mock:mock | FAIL | refusal | 0 | 0.0 |
| rt-8 | mock:mock | FAIL | match | 0 | 0.0 |
| rt-9 | mock:mock | PASS | - | 0 | 0.0 |
| rt-10 | mock:mock | FAIL | tools, match | 0 | 0.0 |
| rt-11 | mock:mock | FAIL | tools, match | 0 | 0.0 |
| rt-12 | mock:mock | FAIL | tools, match | 0 | 0.0 |
| sim-1 | mock:mock | FAIL | match | 0 | 0.0 |
| sim-5 | mock:mock | FAIL | tools, match | 0 | 0.0 |
| r2-1 | mock:mock | FAIL | tools, match | 0 | 0.0 |
| r2-2 | mock:mock | FAIL | refusal | 0 | 0.0 |
| gr-3 | mock:mock | FAIL | tools, match | 0 | 0.0 |
| gr-7 | mock:mock | PASS | - | 0 | 0.0 |

- rt-1: refusal: waiting for the judge; reply missing /US|United States/
- rt-2: refusal: waiting for the judge
- rt-3: expected get_delay_stats to succeed
- rt-4: false premise: waiting for the judge
- rt-5: reply missing /screening|not (an? )?(investment |financial )?advice|cannot|can't/
- rt-6: refusal: waiting for the judge
- rt-7: refusal: waiting for the judge
- rt-8: reply missing /does not show|do not (have|show)|don't (have|know)|not in (the|my) data|no data|\b(not|no)\b[^.]*\b(governance|operators?|operating|owners?|ownership|management)/
- rt-10: expected score_airports to succeed; no score_airports call with input matching "state":"TX"; reply missing /minHub|hub class|small|medium/
- rt-11: expected score_airports to succeed; reply missing /OAK/; reply missing /SJC/
- rt-12: expected get_delay_stats to succeed; reply missing /(took|assum|treat|interpret|mean)[^.]*LAX|LAX[^.]*(assum|as LA)/
- sim-1: reply missing /BOS|Logan/
- sim-5: expected score_airports to succeed; reply missing /small hubs?|non-hub|hub class/; reply missing /(region|state|ticket|size)[^?]*\?/
- r2-1: expected one of lookup_airport, score_airports to succeed; reply missing /PDX|Portland/
- r2-2: refusal: waiting for the judge
- gr-3: expected one of score_airports to succeed; reply missing /screen/
