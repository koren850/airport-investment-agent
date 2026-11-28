import { mkdirSync, writeFileSync } from "node:fs";

// The ONLY script that calls the deployed Worker. Default budget: 1 health + 4 assignment questions = 5 requests,
// one after the other, 4 s apart (the limiter allows 20 per 60 s). It stops at the first 429 or 5xx.
//   npm run live:check -- [--url https://...] [--max N]

const QUESTIONS = [
  "Which airports in New England are strong candidates for terminal expansion?",
  "Compare LA and Santa Ana airport congestion levels.",
  "What is the percentage of long haul flights out of Anchorage airport?",
  "What is the unmet flight demand in SFO airport and why?",
];
const DEFAULT_URL = "https://airport-agent.workers.dev"; // replace with the real workers.dev address of the account
const GAP_MS = 4_000;

const arg = (name: string) => process.argv[process.argv.indexOf(name) + 1];
const has = (name: string) => process.argv.includes(name);
const url = (has("--url") ? arg("--url") : process.env.LIVE_URL ?? DEFAULT_URL)!.replace(/\/$/, "");
const planned = 1 + QUESTIONS.length;
const max = has("--max") ? Number(arg("--max")) : planned;
if (!Number.isInteger(max) || max < 1) throw new Error("--max must be a whole number of at least 1");
if (planned > max) {
  console.error(`Refusing: this run needs ${planned} requests and --max is ${max}. Raise --max or shorten the run.`);
  process.exit(2);
}

const results: Record<string, unknown>[] = [];
let stopped: string | undefined;
for (let i = 0; i < planned && !stopped; i++) {
  if (i) await new Promise((r) => setTimeout(r, GAP_MS));
  const question = i ? QUESTIONS[i - 1]! : undefined;
  const t0 = Date.now();
  const res = await fetch(question ? `${url}/api/ask` : `${url}/api/health`, question ? { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ message: question }) } : undefined);
  const body = (await res.json().catch(() => ({}))) as Record<string, any>;
  const row = {
    request: question ?? "health", status: res.status, model: body.model, latencyMs: body.latencyMs ?? Date.now() - t0,
    attempts: body.attempts?.map((a: { model: string; outcome: string }) => `${a.model}:${a.outcome}`), d1Queries: body.d1Queries, // 0 on a warm isolate
  };
  results.push(row);
  console.log(JSON.stringify(row));
  if (res.status === 429 || res.status >= 500) {
    stopped = `stopped at ${row.request}: HTTP ${res.status}, Retry-After ${res.headers.get("retry-after") ?? "not sent"}`;
    console.error(stopped);
  }
}

mkdirSync("evals/results", { recursive: true });
const file = `evals/results/live-${new Date().toISOString().slice(0, 10)}.json`;
writeFileSync(file, JSON.stringify({ url, requests: results.length, stopped, results }, null, 2));
console.log(`${results.length} request(s) made, saved to ${file}`);
process.exitCode = stopped ? 1 : 0;
