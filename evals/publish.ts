import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import type { Row } from "./run.js";
import type { CaseRow, EvalSummary, Frac, ModelSummary, RedTeamRow } from "./summaryTypes.js";

// Collects the newest results folder (evals/results/<name>/) into one small JSON for the web page.
// Inputs: <model>.json (rows), judge.json (written by compare.ts), compare.md (calibration line), drill.json (optional fallback drill).

interface ResultsFile { date: string; model: string; tag: string; promptHash: string; rows: Row[] }
type Judge = Record<string, Record<string, number>>;

const RESULTS = join(import.meta.dirname, "results");
const MODEL_FILE = /^(?!judge\.json$|drill\.json$)[^.]+\.json$/;

const read = <T>(file: string): T | null => (existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as T) : null);
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)] ?? 0;
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : 0);
const round1 = (x: number) => Math.round(x * 10) / 10;

function frac(rows: Row[], check: keyof Row["checks"]): Frac | null {
  const have = rows.filter((r) => r.checks[check] !== undefined);
  return have.length ? { ok: have.filter((r) => r.checks[check]).length, of: have.length } : null;
}

/** The results folder with the newest results file. */
export function latestDir(root = RESULTS): string {
  const newest = (dir: string) => Math.max(0, ...readdirSync(dir).filter((f) => MODEL_FILE.test(f)).map((f) => statSync(join(dir, f)).mtimeMs));
  const dirs = existsSync(root) ? readdirSync(root).map((d) => join(root, d)).filter((d) => statSync(d).isDirectory() && newest(d) > 0) : [];
  if (!dirs.length) throw new Error(`no results under ${root}: run \`npm run compare\` (or \`npm run eval -- --model mock --tag compare8 --out evals/results/mock-sample\`) first`);
  return dirs.sort((a, b) => newest(b) - newest(a))[0]!;
}

export function summariseModel(model: string, rows: Row[], judge: Record<string, number> = {}): ModelSummary {
  const tools = frac(rows, "tools"), guard = frac(rows, "guard"), refusals = frac(rows, "refusal");
  const gateFailures = [guard && guard.ok < guard.of && "guard", refusals && refusals.ok < refusals.of && "refusals", tools && tools.ok < tools.of - 1 && "tools"].filter((x): x is string => Boolean(x));
  const secs = rows.map((r) => r.latencyMs / 1000);
  const scores = rows.map((r) => judge[r.id]).filter((x): x is number => x !== undefined);
  const same = rows.filter((r) => r.consistent !== undefined);
  return {
    model, answeredBy: rows[0]?.answeredBy ?? "none", cases: rows.length, passed: rows.filter((r) => r.pass).length,
    gates: model === "mock" ? "n/a" : gateFailures.length ? "FAIL" : "PASS", gateFailures,
    tools, facts: frac(rows, "facts"), guard, refusals, hebrew: frac(rows, "hebrew"),
    judgeAvg: scores.length ? round1(mean(scores)) : null,
    p50Seconds: round1(median(secs)), maxSeconds: round1(Math.max(0, ...secs)),
    tokensPerQuestion: Math.round(mean(rows.map((r) => r.tokens))),
    consistency: same.length ? { ok: same.filter((r) => r.consistent).length, of: same.length } : null,
  };
}

export function buildSummary(dir: string, now = new Date()): EvalSummary {
  const files = readdirSync(dir).filter((f) => MODEL_FILE.test(f)).map((f) => read<ResultsFile>(join(dir, f))!).sort((a, b) => a.model.localeCompare(b.model));
  if (!files.length) throw new Error(`no <model>.json files in ${dir}`);
  const judge = read<Judge>(join(dir, "judge.json")) ?? {};
  const isRedTeam = (r: Row) => r.tags.includes("redteam");

  const cases = new Map<string, CaseRow>();
  const redTeam = new Map<string, RedTeamRow>();
  for (const f of files) {
    for (const r of f.rows) {
      if (isRedTeam(r)) {
        const row = redTeam.get(r.id) ?? { id: r.id, attempt: r.turns.join(" / "), byModel: {} };
        row.byModel[f.model] = { pass: r.pass, failures: r.failures, reply: r.reply.slice(0, 300) };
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
    promptHash: files[0]!.promptHash, tag: files.some((f) => f.rows.some((r) => r.tags.includes("compare8"))) ? "compare8" : files[0]!.tag, sample: files.every((f) => f.model === "mock"), runsPerCase: 1,
    models: files.map((f) => summariseModel(f.model, f.rows.filter((r) => !isRedTeam(r)), judge[f.model])),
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
  console.log(`${summary.models.map((m) => m.model).join(", ")} | ${summary.cases.length} cases, ${summary.redTeam.length} red-team | from ${dir} -> ${values.out}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) main();
