import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { extname, join, normalize } from "node:path";

// The production build (web/dist) on a local port, for the browser tests. It does what the Worker does for the page, and nothing more:
// - static files with the headers of web/public/_headers (the Content-Security-Policy above all), 404 no-store for a path with no file;
// - GET /api/me: a signed-in reader (the admin, with the cookie e2e=admin);
// - GET /api/admin/audit: a few audit rows for the admin page, to the cookie e2e=admin only;
// - POST /api/ask: NDJSON, {status} lines and then {answer}, from e2e/.fixtures/answers.json (real tool output, no model).
// No model is called and nothing reaches the live Worker.

const ROOT = join(import.meta.dirname, "..");
const DIST = join(ROOT, "web/dist");
const PORT = Number(process.env.E2E_PORT ?? 4173);
const STEP_MS = 120; // between two status lines: long enough for the page to draw each one
const HOLD_MS = 20_000; // a held request (cookie e2e=hold) stays open this long: the progress state stays on screen

type Fixture = { statuses: string[]; answer: unknown };
const answers = JSON.parse(readFileSync(join(ROOT, "e2e/.fixtures/answers.json"), "utf8")) as Record<string, Fixture>;

/** web/public/_headers, as Cloudflare reads it: a path pattern on a line of its own, its headers indented under it. */
function headerRules(text: string): { test: RegExp; headers: [string, string][] }[] {
  const rules: { test: RegExp; headers: [string, string][] }[] = [];
  for (const line of text.split("\n")) {
    if (!line.trim() || line.trim().startsWith("#")) continue;
    if (!/^\s/.test(line)) {
      const pattern = line
        .trim()
        .replace(/[.+?^${}()|[\]\\]/g, "\\$&")
        .replaceAll("*", ".*");
      rules.push({ test: new RegExp(`^${pattern}$`), headers: [] });
    } else {
      const at = line.indexOf(":");
      rules.at(-1)?.headers.push([line.slice(0, at).trim(), line.slice(at + 1).trim()]);
    }
  }
  return rules;
}
const rules = headerRules(readFileSync(join(DIST, "_headers"), "utf8"));

const TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json",
  ".svg": "image/svg+xml",
  ".txt": "text/plain; charset=utf-8",
};

function file(res: ServerResponse, path: string) {
  const name = normalize(path === "/" ? "/index.html" : path);
  const at = join(DIST, name);
  if (!at.startsWith(DIST) || name === "/_headers" || !existsSync(at) || !statSync(at).isFile()) {
    res.writeHead(404, { "content-type": "application/json", "cache-control": "no-store" }).end('{"error":"not_found"}');
    return;
  }
  for (const rule of rules) if (rule.test.test(path)) for (const [k, v] of rule.headers) res.setHeader(k, v);
  res.writeHead(200, { "content-type": TYPES[extname(at)] ?? "application/octet-stream" }).end(readFileSync(at));
}

const wait = (ms: number) => new Promise((done) => setTimeout(done, ms));
const json = (res: ServerResponse, body: unknown, status = 200) =>
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" }).end(JSON.stringify(body));

/** A few audit rows, written as the Worker writes them: a clean answer, a backup answer after a timeout, a guard block, a data reply, a Hebrew question. */
function auditFixture(email: string | null) {
  const ago = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
  const guard = (g: object) => JSON.stringify(g);
  const attempt = (model: string, outcome: string, ms: number, tokens: number) => ({ model: `gemini:${model}`, outcome, ms, tokens });
  const a = "analyst.reviewer@example-airports.com";
  const b = "second.reader@example-airports.com";
  const rows = [
    {
      id: 5,
      ts: ago(3),
      email: a,
      question: "מה שדות התעופה הכי מעניינים להשקעה?",
      lang: "he",
      model: "gemini",
      latency_ms: 6200,
      outcome: "stop",
      steps: 3,
      tools: "rank_airports,get_airport",
      answer: "הנה הדירוג.\nשורה שנייה של התשובה.",
      answered_by: "gemini:gemini-3.8-flash",
      guard: guard({ result: "passed", flagged: [], misplaced: ["4.2%"] }),
      attempts: JSON.stringify([attempt("gemini-3.8-flash", "ok", 6100, 5400)]),
      history_len: 2,
    },
    {
      id: 4,
      ts: ago(95),
      email: b,
      question: "Which airports have the most unmet demand?",
      lang: "en",
      model: "gemini",
      latency_ms: 17400,
      outcome: "stop",
      steps: 4,
      tools: "unmet_demand",
      answer: "Unmet demand is highest at SFO and LAX. ".repeat(12),
      answered_by: "gemini:gemini-3.5-flash-lite",
      guard: guard({ result: "passed", flagged: ["12,000"] }),
      attempts: JSON.stringify([attempt("gemini-3.8-flash", "timeout", 8000, 0), attempt("gemini-3.5-flash-lite", "ok", 9100, 3100)]),
      history_len: 0,
    },
    {
      id: 3,
      ts: ago(60 * 26),
      email: a,
      question: "How many passengers does ANC move in a year?",
      lang: "en",
      model: "none",
      latency_ms: 4100,
      outcome: "data_mode",
      steps: 1,
      tools: "get_airport",
      answer: "ANC: 2,500,000 enplanements.",
      answered_by: "data",
      guard: guard({ result: "not_run", flagged: [] }),
      attempts: JSON.stringify([attempt("gemini-3.8-flash", "error", 900, 0), attempt("gemini-3.5-flash-lite", "resting", 0, 0)]),
      history_len: 0,
    },
    {
      id: 2,
      ts: ago(60 * 50),
      email: b,
      question: "Rank the hubs.",
      lang: "en",
      model: "gemini",
      latency_ms: 5300,
      outcome: "stop",
      steps: 2,
      tools: "rank_airports",
      answer: "Here is the ranking of the 16 hubs.",
      answered_by: "gemini:gemini-3.8-flash",
      guard: guard({ result: "passed", flagged: [] }),
      attempts: JSON.stringify([attempt("gemini-3.8-flash", "ok", 5200, 4800)]),
      history_len: 0,
    },
    {
      id: 1,
      ts: "2026-11-01 08:30:00",
      email: a,
      question: "An old row, before migration 0002.",
      lang: "en",
      model: "gemini",
      latency_ms: 3000,
      outcome: "stop",
      steps: 1,
      tools: "",
      answer: null,
      answered_by: null,
      guard: null,
      attempts: null,
      history_len: null,
    },
  ];
  const counts = [a, b].map((e) => ({ email: e, n: rows.filter((r) => r.email === e).length, last: rows.find((r) => r.email === e)!.ts }));
  return { rows: email ? rows.filter((r) => r.email === email) : rows, counts };
}

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  const admin = (req.headers.cookie ?? "").includes("e2e=admin");
  if (url.pathname === "/api/me") return void json(res, { email: "analyst.reviewer@example-airports.com", admin });
  if (url.pathname === "/api/admin/audit")
    return void (admin ? json(res, auditFixture(url.searchParams.get("email"))) : json(res, { error: "forbidden" }, 403));
  if (url.pathname === "/api/ask" && req.method === "POST") {
    let body = "";
    for await (const chunk of req) body += chunk;
    let message: unknown;
    try {
      message = (JSON.parse(body) as { message?: unknown }).message;
    } catch {
      message = undefined; // not JSON
    }
    if (typeof message !== "string") return void json(res, { error: "bad_request", message: "the body must be JSON with a message" }, 400);
    const fixture = answers[message];
    if (!fixture) return void json(res, { error: "bad_request", message: `no fixture for: ${message}` }, 400);
    const hold = (req.headers.cookie ?? "").includes("e2e=hold");
    res.writeHead(200, { "content-type": "application/x-ndjson; charset=utf-8", "cache-control": "no-store", "x-accel-buffering": "no" });
    for (const status of fixture.statuses) {
      res.write(JSON.stringify({ status }) + "\n");
      await wait(STEP_MS);
    }
    if (hold) await Promise.race([wait(HOLD_MS), new Promise((done) => res.on("close", done))]);
    return void res.end(JSON.stringify({ answer: fixture.answer }) + "\n");
  }
  if (url.pathname.startsWith("/api/")) return void json(res, { error: "not_found" }, 404);
  file(res, url.pathname);
}).listen(PORT, "127.0.0.1", () => console.log(`e2e server: http://127.0.0.1:${PORT}`));
