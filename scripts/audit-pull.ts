// npm run audit:pull: pulls the audit rows of a review session from D1, and can check the logged answers against this machine's tool data.
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { utcDate } from "../src/cli/entry.js";
import { compareRow, type CliAnswer, type PulledRow, type ReplayResult } from "./auditReplay.js";

// Reads the audit rows of a review session from the REMOTE D1 database into a local, git-ignored file, and can replay them.
//   npm run audit:pull -- --since 2026-11-30                  pull: one read-only SELECT through wrangler
//   npm run audit:pull -- --since 2026-11-30T09:00:00Z --replay   pull, then replay each question locally
//   npm run audit:pull -- --replay --file evals/results/reviewers/2026-11-30.json   replay a file pulled earlier (no network)
// The file holds emails, questions and answers: it stays in evals/results/reviewers/, which git ignores.
// The replay calls no model: `airport ask --model mock --json` on this machine's data (scripts/auditReplay.ts has the check).

const USAGE = `usage:
  npm run audit:pull -- --since <YYYY-MM-DD | YYYY-MM-DDTHH:MM:SSZ> [--replay] [--local] [--out <file>]
  npm run audit:pull -- --replay --file <pulled file>`;
const ROOT = join(import.meta.dirname, "..");
const DIR = join(ROOT, "evals/results/reviewers");
const DATABASE = "airport-agent";
// A UTC date, or a UTC time in the form the Worker writes (toISOString). Nothing else reaches the SQL text.
const SINCE = /^\d{4}-\d{2}-\d{2}(T\d{2}:\d{2}(:\d{2}(\.\d{1,3})?)?Z)?$/;

/** Prints the message and the usage text, then exits with code 2. */
function usage(message: string): never {
  console.error(`${message}\n\n${USAGE}`);
  process.exit(2);
}

/** One read-only SELECT. `--local` reads the wrangler dev database instead: for trying the script without touching the live one. */
function pull(since: string, local: boolean): PulledRow[] {
  const sql = `SELECT * FROM audit WHERE ts >= '${since}' ORDER BY id`;
  const out = execFileSync("npx", ["wrangler", "d1", "execute", DATABASE, local ? "--local" : "--remote", "--json", "--command", sql], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 256 * 1024 * 1024,
    stdio: ["ignore", "pipe", "inherit"],
  });
  const parsed = JSON.parse(out.slice(out.indexOf("["))) as { results?: PulledRow[]; success?: boolean }[]; // wrangler may print a line before the JSON
  if (!parsed[0]?.results) throw new Error("wrangler returned no result set");
  return parsed[0].results;
}

/** Asks one logged question on the local CLI with the mock model. No shell, and "--" before the question: its text is never read as a flag. */
function replayOne(question: string): CliAnswer | undefined {
  const run = spawnSync(
    process.execPath,
    ["--import", "tsx", join(ROOT, "src/cli/main.ts"), "ask", "--model", "mock", "--json", "--", question],
    { cwd: ROOT, encoding: "utf8", maxBuffer: 256 * 1024 * 1024 },
  );
  try {
    return JSON.parse(run.stdout) as CliAnswer; // exit code 1 (no model answer) still prints the JSON
  } catch {
    return undefined;
  }
}

/**
 * Checks every row and writes the verdicts next to the pulled file, as <file>.replay.json.
 * Only a first-turn row with a stored answer is asked again on the CLI; compareRow marks the others as skipped.
 * The exit code is 1 when any row differs.
 */
function replay(file: string, rows: PulledRow[]): void {
  const results: ReplayResult[] = rows.map((row) => compareRow(row, row.answer && !row.history_len ? replayOne(row.question) : undefined));
  const count = (s: ReplayResult["status"]) => results.filter((r) => r.status === s).length;
  const summary = { match: count("match"), differs: count("differs"), not_comparable: count("not_comparable"), skipped: count("skipped") };
  for (const r of results) {
    console.log(`#${r.id} ${r.status.padEnd(14)} ${r.question.replace(/\s+/g, " ").slice(0, 70)}`);
    if (r.status !== "match")
      console.log(`     ${r.note}${r.notInToolOutput.length ? `: ${r.notInToolOutput.slice(0, 12).join(", ")}` : ""}`);
  }
  const out = file.replace(/\.json$/, "") + ".replay.json";
  writeFileSync(
    out,
    JSON.stringify({ replayedAt: new Date().toISOString(), source: file, model: "mock", summary, results }, null, 2) + "\n",
  );
  console.log(`\n${JSON.stringify(summary)}\nSaved ${out}`);
  if (summary.differs) process.exitCode = 1;
}

let values;
try {
  ({ values } = parseArgs({
    options: {
      since: { type: "string" },
      replay: { type: "boolean" },
      file: { type: "string" },
      out: { type: "string" },
      local: { type: "boolean" },
    },
  }));
} catch (err) {
  usage((err as Error).message);
}

if (values.file) {
  if (!values.replay || values.since) usage("--file replays a pulled file: use it with --replay and without --since.");
  replay(values.file, (JSON.parse(readFileSync(values.file, "utf8")) as { rows: PulledRow[] }).rows);
} else {
  if (!values.since) usage("--since is required.");
  if (!SINCE.test(values.since)) usage("--since must be a UTC date (2026-11-30) or time (2026-11-30T09:00:00Z).");
  const rows = pull(values.since, values.local ?? false);
  const file = values.out ?? join(DIR, `${utcDate()}.json`);
  mkdirSync(join(file, ".."), { recursive: true });
  const body = { pulledAt: new Date().toISOString(), since: values.since, source: values.local ? "local" : "remote", rows };
  writeFileSync(file, JSON.stringify(body, null, 2) + "\n");
  console.log(`${rows.length} audit row(s) since ${values.since} saved to ${file}`);
  if (values.replay) replay(file, rows);
}
