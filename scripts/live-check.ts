// npm run live:check: a small, budgeted check of the deployed Worker: the health endpoint, then the four task questions.
import { mkdirSync, writeFileSync } from "node:fs";
import { utcDate } from "../src/cli/entry.js";

// The ONLY script that calls the deployed Worker. Default: 1 health + 4 assignment questions = 5 requests,
// one after the other, 4 s apart (the limiter allows 20 per 60 s). It stops at the first 403, 404, 429 or 5xx,
// at a network error, and at an answer with finish "error".
//   npm run live:check -- [--url https://...] [--max N]     (--max N: only the first N requests)
// The site is behind Cloudflare Access, so every request carries a service token: CF_ACCESS_CLIENT_ID and
// CF_ACCESS_CLIENT_SECRET, read from .env (npm script) or the shell. They are never printed or saved.

const QUESTIONS = [
  "Which airports in New England are strong candidates for terminal expansion?",
  "Compare LA and Santa Ana airport congestion levels.",
  "What is the percentage of long haul flights out of Anchorage airport?",
  "What is the unmet flight demand in SFO airport and why?",
];
const DEFAULT_URL = "https://airport-agent.example.workers.dev";
const GAP_MS = 4_000;
const USAGE = "usage: npm run live:check -- [--url https://...] [--max N]";

/** The value after a flag; a flag with no value is a usage error, not a silent default. */
function flag(name: string): string | undefined {
  const i = process.argv.indexOf(name);
  if (i < 0) return undefined;
  const value = process.argv[i + 1];
  if (!value || value.startsWith("--")) {
    console.error(`${name} needs a value. ${USAGE}`);
    process.exit(2);
  }
  return value;
}

const url = (flag("--url") ?? process.env.LIVE_URL ?? DEFAULT_URL).replace(/\/$/, "");
const maxArg = flag("--max");
const max = maxArg === undefined ? 1 + QUESTIONS.length : Number(maxArg);
if (!Number.isInteger(max) || max < 1) {
  console.error(`--max must be a whole number of at least 1. ${USAGE}`);
  process.exit(2);
}
const clientId = process.env.CF_ACCESS_CLIENT_ID;
const clientSecret = process.env.CF_ACCESS_CLIENT_SECRET;
if (!clientId || !clientSecret) {
  console.error(
    "CF_ACCESS_CLIENT_ID and CF_ACCESS_CLIENT_SECRET are not set. Put the Access service token in .env (it is git-ignored). Nothing was sent.",
  );
  process.exit(2);
}
const accessHeaders = { "CF-Access-Client-Id": clientId, "CF-Access-Client-Secret": clientSecret };
const planned = Math.min(max, 1 + QUESTIONS.length);

// One request at a time. The loop ends at the first request that sets `stopped`.
const results: Record<string, unknown>[] = [];
let stopped: string | undefined;
for (let i = 0; i < planned && !stopped; i++) {
  if (i) await new Promise((r) => setTimeout(r, GAP_MS));
  const question = i ? QUESTIONS[i - 1]! : undefined;
  const t0 = Date.now();
  try {
    // redirect "manual": Access answers a request without a valid token with a 302 to its login page, and that must be seen, not followed.
    const res = await fetch(question ? `${url}/api/ask` : `${url}/api/health`, {
      redirect: "manual",
      headers: question ? { ...accessHeaders, "content-type": "application/json" } : accessHeaders,
      ...(question ? { method: "POST", body: JSON.stringify({ message: question }) } : {}),
    });
    if (res.status >= 300 && res.status < 400 && (res.headers.get("location") ?? "").includes("cloudflareaccess.com")) {
      stopped = `stopped at ${question ?? "health"}: blocked by Access (HTTP ${res.status} to the login page): check the service token and the Service Auth policy`;
      results.push({ request: question ?? "health", status: res.status, blockedByAccess: true });
      console.error(stopped);
      break;
    }
    const body = (await res.json().catch(() => ({}))) as Record<string, any>;
    const row = {
      request: question ?? "health",
      status: res.status,
      model: body.model,
      finish: body.finish,
      latencyMs: body.latencyMs ?? Date.now() - t0,
      attempts: body.attempts?.map((a: { model: string; outcome: string }) => `${a.model}:${a.outcome}`),
      d1Queries: body.d1Queries, // 0 on a warm isolate
    };
    results.push(row);
    console.log(JSON.stringify(row));
    if ([403, 404, 429].includes(res.status) || res.status >= 500)
      stopped = `stopped at ${row.request}: HTTP ${res.status}, Retry-After ${res.headers.get("retry-after") ?? "not sent"}`;
    else if (body.finish === "error") stopped = `stopped at ${row.request}: the Worker answered with finish "error"`;
  } catch (err) {
    results.push({ request: question ?? "health", error: String(err) });
    stopped = `stopped at ${question ?? "health"}: network error ${err}`;
  }
  if (stopped) console.error(stopped);
}

// What was done is saved also when the run stopped early. The exit code is 1 when it did.
mkdirSync("evals/results", { recursive: true });
const file = `evals/results/live-${utcDate()}.json`;
writeFileSync(file, JSON.stringify({ url, requests: results.length, stopped, results }, null, 2));
console.log(`${results.length} request(s) made, saved to ${file}`);
process.exitCode = stopped ? 1 : 0;
