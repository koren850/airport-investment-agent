import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { judgeAnswer, judgeFor } from "./judge.js";
import { casesByTag } from "./cases.js";
import { defaultOut, makeEnv, promptHash, runCases, table, writeResults, type Row } from "./run.js";

// Runs the compare8 cases on both candidates (B first: it is the slowest) and writes compare.md.
// A model answers, a model of another family judges. n = 1 run per case, so a gap of one case is noise.

const FREE_TPM = { b: 8000 } as Record<string, number>; // Groq free tier; A's limit is in evals/limits.md
const FALLBACK_HEADROOM = 1.5;

const n = (rows: Row[], check: keyof Row["checks"]) => {
  const have = rows.filter((r) => r.checks[check] !== undefined);
  return { ok: have.filter((r) => r.checks[check]).length, of: have.length };
};
const frac = (x: { ok: number; of: number }) => (x.of ? `${x.ok}/${x.of}` : "-");
const median = (xs: number[]) => [...xs].sort((a, b) => a - b)[Math.floor((xs.length - 1) / 2)] ?? 0;

export interface Summary {
  model: string;
  line: string; // the table row
  gates: string;
  tokensPerQuestion: number;
  judgeErrors: number;
}

export function summarise(model: string, rows: Row[], judged: Map<string, number | "error">, full: boolean): Summary {
  const [tools, facts, guard, refusal, hebrew] = (["tools", "facts", "guard", "refusal", "hebrew"] as const).map((k) => n(rows, k));
  const scores = [...judged.values()].filter((v): v is number => v !== "error");
  const secs = rows.map((r) => r.latencyMs / 1000);
  const tok = Math.round(rows.reduce((a, r) => a + r.tokens, 0) / (rows.length || 1));
  const same = rows.filter((r) => r.consistent !== undefined);
  // Pick rule gates: guard clean on every case, every refusal, tools on all but one case.
  const failed = [guard!.ok < guard!.of && "guard", refusal!.ok < refusal!.of && "refusals", tools!.ok < tools!.of - 1 && "tools"].filter(Boolean);
  const gates = !full ? "n/a (trial)" : failed.length ? `FAIL: ${failed.join(", ")}` : "PASS";
  const line = [model, frac(tools!), frac(facts!), frac(guard!), frac(refusal!), frac(hebrew!), scores.length ? (scores.reduce((a, b) => a + b, 0) / scores.length).toFixed(1) : "-",
    median(secs).toFixed(1), Math.max(0, ...secs).toFixed(1), String(tok), same.length ? `${same.filter((r) => r.consistent).length}/${same.length}` : "-", gates];
  return { model, line: `| ${line.join(" | ")} |`, gates, tokensPerQuestion: tok, judgeErrors: [...judged.values()].filter((v) => v === "error").length };
}

async function main() {
  const { values } = parseArgs({ options: { tag: { type: "string", default: "compare8" }, out: { type: "string" }, model: { type: "string" }, trial: { type: "boolean", default: false }, repeat: { type: "string", default: "1" }, pause: { type: "string" }, "no-judge": { type: "boolean", default: false } } });
  const out = values.out ?? defaultOut();
  const all = casesByTag(values.tag!);
  const models = values.model ? [values.model] : ["b", "a"]; // --model mock: one run, no judge
  const summaries: Summary[] = [], failedLines: string[] = [], judges = new Set<string>();
  const judgeScores: Record<string, Record<string, number>> = {}; // model -> case id -> total /10, read by evals/publish.ts

  for (const model of models) {
    const cases = values.trial && model === "b" ? all.slice(0, 2) : all;
    const env = makeEnv(model);
    console.log(`\n== ${model}: ${env.deps.providers[0]!.name}:${env.deps.providers[0]!.model}, ${cases.length} cases, prompt hash ${promptHash()}`);
    const rows = await runCases(env, cases, Number(values.repeat), Number(values.pause ?? (model === "mock" ? 0 : 4)) * 1000);
    table(rows);
    writeResults(out, model, values.tag!, rows);

    const judged = new Map<string, number | "error">();
    if (model !== "mock" && !values["no-judge"]) {
      const judge = judgeFor(model === "b" ? "b" : "a");
      judges.add(`${judge.name}:${judge.model} judges ${model}`);
      for (const r of rows) {
        try {
          judged.set(r.id, (await judgeAnswer(judge, { question: r.turns.join("\n"), reference: r.reference, answer: r.reply })).total);
        } catch {
          judged.set(r.id, "error");
        }
      }
    }
    judgeScores[model] = Object.fromEntries([...judged].filter((e): e is [string, number] => e[1] !== "error"));
    summaries.push(summarise(model, rows, judged, cases.length === all.length));
    failedLines.push(...rows.filter((r) => !r.pass).map((r) => `- ${model} ${r.id}: ${r.failures.join("; ")}`));
  }

  const eligible = summaries.filter((s) => s.model in FREE_TPM).map((s) => `${s.model}: ${s.tokensPerQuestion} tokens per question against a ceiling of ${Math.floor(FREE_TPM[s.model]! / FALLBACK_HEADROOM)} (free TPM ${FREE_TPM[s.model]} / ${FALLBACK_HEADROOM}) - ${s.tokensPerQuestion <= FREE_TPM[s.model]! / FALLBACK_HEADROOM ? "eligible as fallback" : "NOT eligible as fallback"}`);
  const md = [
    "| Model | Tools OK | Facts | Guard | Refusals | Hebrew | Judge /10 | p50 s | max s | Tok/question | Consistency | Gates |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...summaries.map((s) => s.line), "",
    `- Date: ${new Date().toLocaleDateString("sv")}. Case set: ${values.tag} (${all.length} cases${values.trial ? ", trial: 2 on B" : ""}). Prompt hash: ${promptHash()}.`,
    `- Judges: ${[...judges].join("; ") || "none run"}. Judge errors: ${summaries.reduce((a, s) => a + s.judgeErrors, 0)}.`,
    "- Agreement with hand labels: run `npm run judge -- --in evals/calibration.json` and write x/6 here.",
    `- Fallback eligibility: ${eligible.join("; ") || "not measured (needs a model with a known free TPM)"}.`,
    `- n = ${values.repeat} run${values.repeat === "1" ? "" : "s"} per case. A gap of one case is noise.`,
    ...(failedLines.length ? ["- Failed cases:", ...failedLines.map((l) => `  ${l}`)] : []),
  ].join("\n");
  writeFileSync(join(out, "compare.md"), md + "\n");
  writeFileSync(join(out, "judge.json"), JSON.stringify(judgeScores, null, 2));
  console.log(`\n${md}\n\nwritten to ${join(out, "compare.md")}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
