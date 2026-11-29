# Security and privacy: every control

Appendix to [DESIGN.md](../DESIGN.md), section 7.

**What is protected:** model quota and cost, the honesty of answers, and the audit trail. There is no customer data in
the system; all data is public.

| Control | What it does |
|---|---|
| Cloudflare Access | Anonymous visitors are stopped at the edge by an email one-time code. This is configured outside the repository |
| Token check in the Worker | Every API route except health verifies the signed Access token itself (RS256, audience, issuer, expiry) and fails closed: if the settings are empty, every call is a 403. `/api/health` is deliberately open and returns only `{ok, demo}` |
| Rate limit | 20 requests per 60 seconds per signed-in email, applied **before** the body is read, so a flood costs almost nothing. There is no daily per-user cap |
| Request checks | Same-origin check (cross-origin requests refused), `application/json` only, message 1,000 characters, body capped while reading (a missing Content-Length cannot fill memory), history trimmed server-side |
| Kill switch | `DEMO_ENABLED=false` returns 503 on the chat route. Health still answers |
| Loop limits | Per model: 5 model calls (up to 4 tool rounds) and at most 6 tool calls per model reply. Per question: 8 model calls, 20 s per model call (8 s for the first of an attempt), 45 s total |
| No model-written SQL | Tools run fixed SQL with bound parameters. Model arguments are checked **before** the tool runs: an airport code is a string of 2-40 characters that must be a known city alias, a known metro-area name (list arguments only, opened into its airports), or match a 3-character code pattern before any SQL runs; a region is a string checked against a fixed map; hub class and sort order are enums; weights are numbers from 0 to 1 |
| Read-only tools | The agent's tools only read. There is no tool that writes, sends or fetches arbitrary URLs |
| Injection handling | Text in the question or in a tool result is data, not instructions (prompt rule R7). A canary marker detects a prompt leak in the red-team cases |
| Number guard | A figure is shown only if its value appears in this turn's tool results, the user's own message, or a short reference list. Otherwise the model gets one rewrite, then the next model tries, then the user sees a code-written reply with the raw tool data |
| Output safety | Model text is shown as plain text. No raw HTML, no CORS headers, `nosniff`, `no-store` |
| Secrets | Model keys are Worker secrets. `.env` and `.dev.vars` are git-ignored. `gitleaks` is run by hand before a merge to main (it is not in CI) |

**Audit log (disclosed).** Each question and its answer are stored with the signed-in email, in their own table of the
D1 database. A row holds the question (cut to 1,000 characters), the answer text the reader saw (cut to 8,000), who
wrote it (`answered_by`: the model, `data` when the reply is the tool data, `none` when it is a fixed line), the number
guard's result with the numbers it flagged, the model attempts (model, time, tokens, outcome), language, latency,
outcome, step count, tool names, and how many earlier turns came with the question. Not stored: the text of earlier
turns, tool inputs and outputs, the IP address. The page footer says questions and answers are logged with the
signed-in email. The write is best-effort (`waitUntil`): it never delays or fails an answer, and requests refused by the
gate (rate limit, size, bad input) are not logged. Worker logs never contain message text. The log is readable by one
admin email only (`#/admin`); the admin can also copy it to a git-ignored local file (`npm run audit:pull`,
[operations.md](operations.md#after-a-review-session)). Audit rows have no automatic retention yet; purge by hand
(`ts` is an ISO string). Next step: a scheduled 30-day purge.

```bash
npx wrangler d1 execute airport-agent --remote --command "DELETE FROM audit WHERE ts < strftime('%Y-%m-%dT%H:%M:%fZ','now','-30 days')"
```

**Where data goes.** Questions and tool results are sent to the model provider (Google). Per provider terms
(Nov 2026), the paid Gemini tier is not used to improve products. Groq is used only by the offline evals (model b and the
judge), never by the live site. Voice input uses
the browser's speech service, which for Chrome sends audio to Google. The page says so. The demo handles public data
only. In a regulated enterprise, the same code would run against a paid, no-training model endpoint inside the company's
cloud.

**Static headers:** `web/public/_headers` sets a CSP (`default-src 'self'`, no inline script), `nosniff`, `no-referrer`,
`X-Frame-Options: DENY` and a Permissions-Policy that allows only the microphone. The file as deployed:

```
/*
  Content-Security-Policy: default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'self'
  X-Content-Type-Options: nosniff
  Referrer-Policy: no-referrer
  X-Frame-Options: DENY
  Permissions-Policy: microphone=(self), camera=(), geolocation=()
```

Inline styles are still allowed (`style-src 'unsafe-inline'`); scripts are not.

**Not built, on purpose:** Turnstile, a daily per-user cap. Per-client rate limits do not stop rotation of addresses or
accounts; the kill switch is the backstop.

## Access and routes

The site is private. Anonymous visitors are stopped by Cloudflare Access (an email one-time code), which is configured
outside the repository. The Worker also verifies the signed Access token itself on every API route and fails closed, so
a request that skips the edge still gets a 403. `/api/health` is deliberately open and returns only `{ok, demo}`.
Routes: `POST /api/ask`, `GET /api/me`, `GET /api/admin/audit` (admin only), `GET /api/health`. `/api/ask` can stream status lines before the answer; they are written by code from the tool name and the tool result (the airport codes the database returned, a row count), never from the model's text or tool input.

Local development: `ACCESS_DISABLED=true` in `.dev.vars` skips the Access check, and is honoured only for requests to
`localhost` / `127.0.0.1`. The audit table's migrations are applied with `npx wrangler d1 migrations apply airport-agent
--remote`, before the deploy that needs them. `/api/admin/audit` and the `#/admin` page are for `ADMIN_EMAIL` only (last 200 rows; per-person counts cover
the last 7 days).
