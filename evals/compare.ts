import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { judgeAnswer, judgeFor } from "./judge.js";
import { CASES, casesByTag } from "./cases.js";
import { applyJudge, type JudgeVerdict } from "./checks.js";
import { defaultOut, makeEnv, parseRepeat, promptHash, runCases, table, writeResults } from "./run.js";
import { forTag, judgeScoresOf, keptCalibration, keptFailures, mergeJudge, mergeTableRows, summariseModel, summaryLine } from "./summarise.js";
import type { ModelSummary } from "./summaryTypes.js";

// Runs the compare8 cases on both candidates (B first: it is the slowest) and writes compare.md.
// A model answers, a model of another family judges. n = 1 run per case, so a gap of one case is noise.

const FREE_TPM = { b: 8000 } as Record<string, number>; // Groq free tier; A's limit is in evals/limits.md
const FALLBACK_HEADROOM = 1.5;

async function main() {
  const { values } = parseArgs({ options: { tag: { type: "string", default: "compare8" }, out: { type: "string" }, model: { type: "string" }, trial: { type: "boolean", default: false }, repeat: { type: "string", default: "1" }, pause: { type: "string" }, "no-judge": { type: "boolean", default: false } } });
  const out = values.out ?? defaultOut();
  const all = casesByTag(values.tag!);
  const models = values.model ? [values.model] : ["b", "a"]; // --model mock: one run, no judge
  const summaries: ModelSummary[] = [], failedLines: string[] = [], judges = new Set<string>();
  let judgeErrors = 0;
  const judgeScores: Record<string, Record<string, number>> = {}; // model -> case id -> total /10, read by evals/publish.ts

  for (const model of models) {
    const cases = values.trial && model === "b" ? all.slice(0, 2) : all;
    const env = makeEnv(model);
    console.log(`\n== ${model}: ${env.deps.providers[0]!.name}:${env.deps.providers[0]!.model}, ${cases.length} cases, prompt hash ${promptHash()}`);
    const rows = await runCases(env, cases, parseRepeat(values.repeat), Number(values.pause ?? (model === "mock" ? 0 : 4)) * 1000);
    let judged = rows;
    if (model !== "mock" && !values["no-judge"]) {
      const judge = judgeFor(model === "b" ? "b" : "a");
      judges.add(`${judge.name}:${judge.model} judges ${model}`);
      judged = [];
      for (const r of rows) {
        if (r.answeredBy === "none") { judged.push(r); continue; } // the model gave no answer: nothing to judge
        try {
          const j = await judgeAnswer(judge, { question: r.turns.join("\n"), reference: r.reference, answer: r.reply });
          const verdict: JudgeVerdict = { total: j.total, pass: j.pass, refused: j.refused, acceptedFalsePremise: j.acceptedFalsePremise, evidence: { refused: j.flagEvidence.refused, acceptedFalsePremise: j.flagEvidence.acceptedFalsePremise } };
          const g = applyJudge({ checks: r.checks, failures: r.failures }, CASES.find((c) => c.id === r.id)!.expect, verdict);
          judged.push({ ...r, checks: g.checks, failures: g.failures, pass: g.failures.length === 0, judge: verdict });
        } catch {
          judged.push(r);
          judgeErrors++;
        }
      }
    }
    table(judged);
    // compare.md, judge.json and (later) summary.json all come from the merged rows of the run's case set
    const merged = forTag(writeResults(out, model, values.tag!, judged), values.tag!);
    judgeScores[model] = judgeScoresOf(merged);
    summaries.push(summariseModel(model, merged, judgeScores[model], merged.length >= all.length));
    failedLines.push(...merged.filter((r) => !r.pass).map((r) => `- ${model} ${r.id}: ${r.failures.join("; ")}`));
  }

  const eligible = summaries.filter((s) => s.model in FREE_TPM).map((s) => `${s.model}: ${s.tokensPerQuestion} tokens per question against a ceiling of ${Math.floor(FREE_TPM[s.model]! / FALLBACK_HEADROOM)} (free TPM ${FREE_TPM[s.model]} / ${FALLBACK_HEADROOM}) - ${s.tokensPerQuestion <= FREE_TPM[s.model]! / FALLBACK_HEADROOM ? "eligible as fallback" : "NOT eligible as fallback"}`);
  // compare.md and judge.json keep what an earlier run of another model wrote: only this run's models are replaced.
  const mdFile = join(out, "compare.md"), judgeFile = join(out, "judge.json");
  const before = existsSync(mdFile) ? readFileSync(mdFile, "utf8") : null;
  const ran = new Set(summaries.map((s) => s.model));
  const table8 = mergeTableRows(before, new Map(summaries.map((s) => [s.model, summaryLine(s)])));
  const failed = [...failedLines, ...keptFailures(before, ran)];
  const md = [
    "| Model | Tools OK | Facts | Guard | Refusals | Hebrew | Judge /10 | p50 s | max s | Tok/question | Consistency | Gates |",
    "|---|---|---|---|---|---|---|---|---|---|---|---|",
    ...table8, "",
    `- Date: ${new Date().toLocaleDateString("sv")}. Case set: ${values.tag} (${all.length} cases${values.trial ? ", trial: 2 on B" : ""}). Prompt hash: ${promptHash()}.`,
    `- Judges: ${[...judges].join("; ") || "none run"}. Judge errors: ${judgeErrors}.`,
    keptCalibration(before) ?? "- Agreement with hand labels: run `npm run judge -- --in evals/calibration.json` and write x/6 here.",
    `- Fallback eligibility: ${eligible.join("; ") || "not measured (needs a model with a known free TPM)"}.`,
    `- n = ${values.repeat} run${values.repeat === "1" ? "" : "s"} per case. A gap of one case is noise.`,
    ...(failed.length ? ["- Failed cases:", ...failed.map((l) => `  ${l}`)] : []),
  ].join("\n");
  writeFileSync(mdFile, md + "\n");
  let oldJudge = {};
  try {
    oldJudge = existsSync(judgeFile) ? JSON.parse(readFileSync(judgeFile, "utf8")) : {};
  } catch { /* unreadable: start again */ }
  writeFileSync(judgeFile, JSON.stringify(mergeJudge(oldJudge, judgeScores), null, 2));
  console.log(`\n${md}\n\nwritten to ${mdFile}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
