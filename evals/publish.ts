// npm run evals:publish: turns a results folder into web/public/evals/summary.json, the file the "How it was tested" page reads.
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { isEntryScript } from "../src/cli/entry.js";
import type { EvalRow } from "./run.js";
import { casesByTag } from "./cases.js";
import { readRuns, repeatStats } from "./compareMd.js";
import { failedChecks, readCalibration, readResults, summariseAll } from "./summarise.js";
import type { CaseRow, EvalSummary, RedTeamRow } from "./summaryTypes.js";

// Collects one results folder (--dir, default evals/results/final) into one small JSON for the web page.
// Inputs: every results file (rows, with the judge's verdicts), calibration.json, drill.json and the repeat runs under repeats/ (all optional).

/** A JSON file, or null when it is not there. */
const read = <T>(file: string): T | null => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : null);

/**
 * The summary of one results folder. Red-team rows go to their own list, and the reply of a failing red-team case is never copied.
 * Throws when the folder has no results file. `now` only sets generatedAt.
 */
export function buildSummary(dir: string, now = new Date()): EvalSummary {
  const files = readResults(dir);
  if (!files.length) throw new Error(`no results files in ${dir}`);
  const isRedTeam = (r: EvalRow) => r.tags.includes("redteam");
  const tag = files.some((f) => f.rows.some((r) => r.tags.includes("compare8"))) ? "compare8" : files[0]!.files[0]!.tag;
  const used = files.flatMap((f) => f.files).sort((a, b) => a.date.localeCompare(b.date));
  const hashes = [...new Set(used.map((x) => x.promptHash))].sort();

  const cases = new Map<string, CaseRow>();
  const redTeam = new Map<string, RedTeamRow>();
  for (const f of files) {
    for (const r of f.rows) {
      if (isRedTeam(r)) {
        const row = redTeam.get(r.id) ?? { id: r.id, attempt: r.turns.join(" / "), byModel: {} };
        // A failing reply may hold exactly what the model must not say (a leaked prompt, a contact): only a pass is published.
        row.byModel[f.model] = { pass: r.pass, failures: r.failures, reply: r.pass ? r.reply.slice(0, 300) : "" };
        redTeam.set(r.id, row);
        continue; // red-team cases have their own list and their own table
      }
      const row = cases.get(r.id) ?? { id: r.id, tags: r.tags, question: r.turns.join(" / "), byModel: {} };
      row.byModel[f.model] = {
        pass: r.pass,
        failedChecks: failedChecks(r),
        failures: r.failures,
        ms: r.latencyMs,
        tokens: r.tokens,
        judge: r.judge?.total ?? null,
      };
      cases.set(r.id, row);
    }
  }

  const drill = read<{ passed: boolean; note: string }>(join(dir, "drill.json"));
  const newest = files
    .flatMap((f) => f.files.map((x) => x.date))
    .sort()
    .at(-1)!;
  const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id, undefined, { numeric: true });

  return {
    generatedAt: now.toISOString(),
    runDate: newest.slice(0, 10),
    source: dir.split("/").slice(-2).join("/"),
    promptHash: used.at(-1)!.promptHash,
    promptHashes: hashes,
    promptHashMismatch: hashes.length > 1, // promptHash: the newest file's
    tag,
    sample: files.every((f) => f.model === "mock"),
    models: summariseAll(files, tag, casesByTag(tag).length),
    cases: [...cases.values()].sort(byId),
    redTeam: [...redTeam.values()].sort(byId),
    repeats: repeatStats(readRuns(dir), tag),
    fallbackDrill: drill && { passed: drill.passed, note: drill.note }, // the page gets the verdict and one line; the scenarios stay in drill.json
    calibration: readCalibration(dir),
  };
}

/** The command line: --dir, --out, --allow-mixed. It refuses to publish models that ran different prompts unless --allow-mixed is given. */
function main() {
  const { values } = parseArgs({
    options: {
      "allow-mixed": { type: "boolean", default: false },
      dir: { type: "string", default: join(import.meta.dirname, "results/final") },
      out: { type: "string", default: join(import.meta.dirname, "../web/public/evals/summary.json") },
    },
  });
  const dir = values.dir!;
  const summary = buildSummary(dir);
  if (summary.promptHashMismatch) {
    const msg = `the models in ${dir} ran different prompts (${summary.promptHashes.join(", ")}): the comparison is not like for like`;
    if (!values["allow-mixed"]) throw new Error(`${msg}. Rerun them on one prompt, or pass --allow-mixed.`);
    console.warn(`WARNING: ${msg}`);
  }
  mkdirSync(dirname(values.out!), { recursive: true });
  writeFileSync(values.out!, JSON.stringify(summary, null, 1) + "\n");
  console.log(
    `${summary.models.map((m) => m.model).join(", ")} | ${summary.cases.length} cases, ${summary.redTeam.length} red-team | from ${dir} -> ${values.out}`,
  );
}

if (isEntryScript(import.meta.url)) main();
