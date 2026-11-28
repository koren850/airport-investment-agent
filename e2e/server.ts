import { existsSync, readFileSync, statSync } from "node:fs";
import { createServer, type ServerResponse } from "node:http";
import { extname, join, normalize } from "node:path";

// The production build (web/dist) on a local port, for the browser tests. It does what the Worker does for the page, and nothing more:
// - static files with the headers of web/public/_headers (the Content-Security-Policy above all), 404 no-store for a path with no file;
// - GET /api/me: a signed-in reader;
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

createServer(async (req, res) => {
  const url = new URL(req.url ?? "/", "http://localhost");
  if (url.pathname === "/api/me") return void json(res, { email: "analyst.reviewer@example-airports.com", admin: false });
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
