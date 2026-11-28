# Work log

Times are Israel time (UTC+2). Commit times are in `git log`.

## Thu 26 Nov
- Assignment received. Research on public aviation data sources (BTS T-100, BTS On-Time, FAA enplanements and TAF, OurAirports). Built the data snapshot and a starter (agent loop, mock model, lookup tool).

## Fri 27 Nov
- Planning: architecture, scoring method, model selection and evals, security, voice, test plan. Plan reviewed from several angles before any code.

## Sat 28 Nov
- 10:39 Repo created from the starter (M2 start).
- 10:44-10:53 M2-M5: runtime-neutral core, OpenAI-compatible adapter, CLI, serving DB with golden rows, Worker + D1 deployed with `/api/health`.
- 11:00 Project moved to issues + PRs + CI.
- 11:00-11:20 M6-M10 merged: deterministic scoring, data tools, prompt, number guard, fallback (#14); chat UI, gate, voice input (#15); eval runner, compare, LLM judge (#16); spoken replies (#21); evals dashboard (#24).
- 11:45 Review fixes for the number guard, fallback paths and tool contracts (#25). Every merge from here on is reviewed by an independent AI reviewer with no prior context; findings fixed before merge.
- 11:55-12:10 Private access with Cloudflare Access + JWT check in the Worker, audit log (#28); eval fixes (#27); score breakdown and weight sliders (#23); US map (#30); DESIGN.md and README (#29).
- 12:15-12:45 QA wave: browser QA, security test, data check against primary sources, fresh-reviewer audit, readability audit. Fixes: weight sensitivity analysis (#31), readability pass (#35), security lows (#34), agent behaviour + CLI chat (#33), UI polish (#32), verified constraint facts with primary sources (#36).
- 12:55 Number-guard URL handling (#38). First real-model comparison run (Gemini 8/8 vs Qwen 6/8).
- 13:25 Simplification + state-machine bug fixes in the agent loop and access cache (#39).
- 13:45 Eval failures fixed at the root (#41). Visual redesign of the web UI (#40), checked in the browser at 1440/1024/375, light and dark, English and Hebrew.
- 14:00 Checklist reconciled against the repo; test fixtures use neutral example emails (#43).
- 14:20 Number guard shortened (non-ASCII digits fail closed) and eval results simplified: one file per model and tag, newest prompt only (#42). Deployed; live check green.
