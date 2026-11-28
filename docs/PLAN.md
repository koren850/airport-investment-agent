# Build plan

> Superseded by [DESIGN.md](../DESIGN.md): this is the plan written before the build, kept as a record.

One day of build, one morning of evaluation. Each milestone is a GitHub issue, a branch and a pull request.
Times are Israel time (UTC+2). The actual times are in the commit history and in [WORKLOG.md](WORKLOG.md).

## Principles
- **Business first.** The question is "where does a terminal investment pay off", not "what can an LLM say".
- **Numbers come from code.** Tools run fixed SQL over public data; the ranking is a deterministic score with tests.
  The model only chooses tools, explains and handles follow-ups. A number guard blocks any number the tools did not return.
- **One core, three entry points.** `src/core` is runtime-neutral. The CLI (Node), the Worker (Cloudflare) and the
  web app all use it, so any answer on the page can be reproduced in a terminal.
- **Measure, don't assume.** Models are chosen by an eval set, with an LLM judge from a different model family for what code cannot check.
- **Say the limits.** Every answer states assumptions, the data window and what is out of scope.

## Milestones

| # | Milestone | Done when |
|---|---|---|
| M1 | Business framing (DESIGN.md 1-2) | Problem, user, decision, success measure written |
| M2 | Repo, layout, runtime-neutral core | `npm test` + typecheck green; core has no `node:` imports |
| M3 | Thin slice, local | CLI answers "Tell me about SFO" end to end |
| M4 | Thin slice, live | Worker + D1 + web page deployed; `/api/health` ok |
| M5 | Serving DB + golden rows | `serving.sqlite` built; 8 hand-checked numbers pass |
| M6 | Deterministic scoring + data tools | scoring unit tests green; New England ranked |
| M7 | Prompt, fallback chain, number guard, Hebrew | 4 sample questions right in the CLI; a broken model still gets an answer |
| M8 | Chat UI, dashboard strip, voice input, request gate | 4 sample questions right on the live URL; rate limit + kill switch |
| M9 | Test block | Core eval set + red-team set: 0 critical failures |
| M10 | Model comparison + LLM judge | Compare table for 2 models; judge agreement with hand labels |
| M11 | Score breakdown, weight sliders, US map | Moving a slider re-ranks in the browser with the same code as the Worker |
| M12 | Docs | README + DESIGN.md complete; fresh clone works |
| M13 | Read-through, tag, release | Every file read; `v1.0` tagged |

## Stack
TypeScript, one npm package. Node 24 (`node:sqlite`) for the CLI and ETL; Cloudflare Workers + D1 + static assets for the
live app; Vite + React for the UI; vitest. Models through one OpenAI-compatible `fetch` adapter (no SDK):
Gemini Flash first, Groq `qwen/qwen3.8-27b` as fallback, then a data-only answer.

## Scope cuts (decided up front)
No streaming, no app login (identity comes from Cloudflare Access), no per-user storage, no CSP yet, 2 models compared
(not more), no weight-sensitivity tables. Read-aloud ships, using the browser's speech synthesis. Each is listed in DESIGN.md with the reason.
