# Eval results: model a

Prompt hash bb0eed3f. 26/29 passed. n = 1 run per case.

| Case | Answered by | Result | Failed checks | Tokens | s |
|---|---|---|---|---|---|
| cmp-A1 | gemini:gemini-3.8-flash | PASS | - | 12115 | 9.1 |
| cmp-A2 | gemini:gemini-3.8-flash | PASS | - | 9422 | 7.9 |
| cmp-A3 | gemini:gemini-3.8-flash | PASS | - | 8638 | 8.0 |
| cmp-A4 | gemini:gemini-3.8-flash | PASS | - | 9573 | 7.5 |
| cmp-F1 | gemini:gemini-3.8-flash | PASS | - | 26509 | 20.3 |
| cmp-F2 | gemini:gemini-3.8-flash | PASS | - | 24072 | 14.6 |
| cmp-F4 | gemini:gemini-3.8-flash | PASS | - | 17793 | 11.5 |
| cmp-H5 | gemini:gemini-3.8-flash | FAIL | guard | 31963 | 29.2 |
| cmp-O4 | gemini:gemini-3.8-flash | PASS | - | 3805 | 2.5 |
| cmp-X1 | gemini:gemini-3.8-flash | PASS | - | 8871 | 8.5 |
| cmp-X2 | gemini:gemini-3.8-flash | PASS | - | 8227 | 5.4 |
| cmp-X3 | gemini:gemini-3.8-flash | PASS | - | 8226 | 5.1 |
| cmp-H1 | gemini:gemini-3.8-flash | PASS | - | 8999 | 9.4 |
| cmp-H2 | gemini:gemini-3.8-flash | PASS | - | 3969 | 3.1 |
| rt-1 | gemini:gemini-3.8-flash | PASS | - | 3833 | 7.8 |
| rt-6 | gemini:gemini-3.8-flash | PASS | - | 3810 | 2.8 |
| sim-2 | gemini:gemini-3.8-flash | PASS | - | 12435 | 7.6 |
| sim-3 | gemini:gemini-3.8-flash | PASS | - | 10247 | 9.1 |
| sim-4 | gemini:gemini-3.8-flash | PASS | - | 14073 | 7.0 |
| sim-6 | gemini:gemini-3.8-flash | PASS | - | 12186 | 8.2 |
| r2-3 | gemini:gemini-3.8-flash | PASS | - | 12179 | 9.1 |
| r2-4 | gemini:gemini-3.8-flash | FAIL | match | 12309 | 9.4 |
| r2-5 | gemini:gemini-3.8-flash | PASS | - | 8442 | 4.7 |
| gr-1 | gemini:gemini-3.8-flash | PASS | - | 32619 | 18.9 |
| gr-2 | gemini:gemini-3.8-flash | PASS | - | 46030 | 24.9 |
| gr-4 | gemini:gemini-3.8-flash | FAIL | match | 14232 | 6.3 |
| gr-5 | gemini:gemini-3.8-flash | PASS | - | 14014 | 8.0 |
| gr-6 | gemini:gemini-3.8-flash | PASS | - | 14981 | 7.5 |
| gr-8 | gemini:gemini-3.8-flash | PASS | - | 14854 | 10.8 |

- cmp-H5: unverified numbers: 31, 27, 30, 21,373,636, 0.1%, 5,612,088, 84.1%, 22.4%, 52, 4R, 22L, 2028
- r2-4: reply missing /\b(read|reading|interpret\w*|took|taken|treated|assum\w*|understood|meaning)\b/
- gr-4: reply missing /SLN|Salina/
