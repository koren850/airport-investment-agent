import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import type { Row } from "./run.js";
import { forTag, runsPerCase, summariseModel } from "./summarise.js";
import type { CaseRow, EvalSummary, RedTeamRow } from "./summaryTypes.js";

// Collects the newest results folder (evals/results/<name>/) into one small JSON for the web page.
// Inputs: <model>.json (rows), judge.json (written by compare.ts), compare.md (calibration line), drill.json (optional fallback drill).

interface ResultsFile { date: string; model: string; tag: string; promptHash: string; rows: Row[] }
type Judge = Record<string, Record<string, number>>;

const RESULTS = join(import.meta.dirname, "results");
const MODEL_FILE = /^(?!judge\.json$|drill\.json$)[^.]+\.json$/;

const read = <T>(file: string): T | null => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : null);

/** A results file, or null for a json file that is not one (a drill note, a stray {}). */
function resultsFile(file: string): ResultsFile | null {
  try {
    const j = JSON.parse(readFileSync(file, "utf8"));
    return Array.isArray(j?.rows) && typeof j.date === "string" && typeof j.model === "string" && !Number.isNaN(Date.parse(j.date)) ? (j as ResultsFile) : null;
  } catch {
    return null;
  }
}
const resultsIn = (dir: string): ResultsFile[] => readdirSync(dir).filter((f) => MODEL_FILE.test(f)).map((f) => resultsFile(join(dir, f))).filter((f): f is ResultsFile => f !== null);

/** The results folder whose results files have the newest `date` (file times change on every copy or checkout). */
export function latestDir(root = RESULTS): string {
  const newest = (dir: string) => Math.max(0, ...resultsIn(dir).map((f) => Date.parse(f.date)));
  const dirs = existsSync(root) ? readdirSync(root).map((d) => join(root, d)).filter((d) => statSync(d).isDirectory() && newest(d) > 0) : [];
  if (!dirs.length) throw new Error(`no results under ${root}: run \`npm run compare\` (or \`npm run eval -- --model mock --tag compare8 --out evals/results/mock-sample\`) first`);
  return dirs.sort((a, b) => newest(b) - newest(a))[0]!;
}

export { summariseModel };

export function buildSummary(dir: string, now = new Date()): EvalSummary {
  const files = resultsIn(dir).sort((a, b) => a.model.localeCompare(b.model));
  if (!files.length) throw new Error(`no <model>.json results files in ${dir}`);
  const judge = read<Judge>(join(dir, "judge.json")) ?? {};
  const isRedTeam = (r: Row) => r.tags.includes("redteam");
  const graded = (f: ResultsFile) => f.rows.filter((r) => !isRedTeam(r));
  const tag = files.some((f) => f.rows.some((r) => r.tags.includes("compare8"))) ? "compare8" : files[0]!.tag;
  const ofTag = (f: ResultsFile) => forTag(graded(f), tag); // the rows compare.md summarises too
  const biggest = Math.max(...files.map((f) => ofTag(f).length));
  const hashes = [...new Set(files.map((f) => f.promptHash))].sort();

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
      row.byModel[f.model] = { pass: r.pass, failedChecks: Object.entries(r.checks).filter(([, v]) => v === false).map(([k]) => k), failures: r.failures, ms: r.latencyMs, tokens: r.tokens, judge: judge[f.model]?.[r.id] ?? null };
      cases.set(r.id, row);
    }
  }

  const md = existsSync(join(dir, "compare.md")) ? readFileSync(join(dir, "compare.md"), "utf8") : "";
  const cal = md.match(/Agreement with hand labels:[^\n]*?(\d+)\/(\d+)/);
  const drill = read<{ passed: boolean; note: string }>(join(dir, "drill.json"));
  const newest = files.map((f) => f.date).sort().at(-1)!;
  const byId = (a: { id: string }, b: { id: string }) => a.id.localeCompare(b.id, undefined, { numeric: true });

  return {
    generatedAt: now.toISOString(), runDate: newest.slice(0, 10), source: dir.split("/").slice(-2).join("/"),
    promptHash: hashes[0]!, promptHashes: hashes, promptHashMismatch: hashes.length > 1,
    tag, sample: files.every((f) => f.model === "mock"),
    runsPerCase: runsPerCase(files.flatMap((f) => f.rows)),
    models: files.map((f) => summariseModel(f.model, ofTag(f), judge[f.model], ofTag(f).length >= biggest)),
    cases: [...cases.values()].sort(byId), redTeam: [...redTeam.values()].sort(byId),
    fallbackDrill: drill, calibration: cal ? { agree: Number(cal[1]), of: Number(cal[2]) } : null,
  };
}

function main() {
  const { values } = parseArgs({ options: { in: { type: "string" }, out: { type: "string", default: join(import.meta.dirname, "../web/public/evals/summary.json") } } });
  const dir = values.in ?? latestDir();
  const summary = buildSummary(dir);
  mkdirSync(dirname(values.out!), { recursive: true });
  writeFileSync(values.out!, JSON.stringify(summary, null, 1) + "\n");
  if (summary.promptHashMismatch) console.warn(`WARNING: the models in ${dir} ran different prompts (${summary.promptHashes.join(", ")}): the comparison is not like for like`);
  console.log(`${summary.models.map((m) => m.model).join(", ")} | ${summary.cases.length} cases, ${summary.redTeam.length} red-team | from ${dir} -> ${values.out}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
