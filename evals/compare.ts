import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { judgeFor, judgeRow } from "./judge.js";
import { casesByTag } from "./cases.js";
import { defaultOut, makeEnv, promptHash, runCases, table, writeResults } from "./run.js";
import { forTag, readResults, summariseAll, summaryLine } from "./summarise.js";

// Runs the compare8 cases on both candidates (B first: it is the slowest) and writes compare.md.
// A model answers, a model of another family judges. n = 1 run per case, so a gap of one case is noise.
// Each model run replaces <out>/<model>.json; compare.md is then written from every <model>.json in <out>.

const FREE_TPM = { b: 8000 } as Record<string, number>; // Groq free tier; model A has no entry, so it is not throttled
const FALLBACK_HEADROOM = 1.5;

async function main() {
  const { values } = parseArgs({ options: { tag: { type: "string", default: "compare8" }, out: { type: "string" }, model: { type: "string" }, trial: { type: "boolean", default: false }, pause: { type: "string" }, "no-judge": { type: "boolean", default: false } } });
  const out = values.out ?? defaultOut();
  const all = casesByTag(values.tag!);
  const models = values.model ? [values.model] : ["b", "a"]; // --model mock: one run, no judge
  const judges = new Set<string>();
  let judgeErrors = 0;

  for (const model of models) {
    const cases = values.trial && model === "b" ? all.slice(0, 2) : all;
    const env = makeEnv(model);
    console.log(`\n== ${model}: ${env.deps.providers[0]!.name}:${env.deps.providers[0]!.model}, ${cases.length} cases, prompt hash ${promptHash()}`);
    const rows = await runCases(env, cases, Number(values.pause ?? (model === "mock" ? 0 : 4)) * 1000);
    let judged = rows;
    if (model !== "mock" && !values["no-judge"]) {
      const judge = judgeFor(model === "b" ? "b" : "a");
      judges.add(`${judge.name}:${judge.model} judges ${model}`);
      judged = [];
      for (const r of rows) {
        if (r.answeredBy === "none") { judged.push(r); continue; } // the model gave no answer: nothing to judge
        try {
          judged.push(await judgeRow(judge, r));
        } catch {
          judged.push(r);
          judgeErrors++;
        }
      }
    }
    table(judged);
    writeResults(out, model, values.tag!, judged);
  }

  const files = readResults(out);
  const summaries = summariseAll(files, values.tag!);
  const failedLines = files.flatMap((f) => forTag(f.rows, values.tag!).filter((r) => !r.pass).map((r) => `${f.model} ${r.id}: ${r.failures.join("; ")}`));
  const eligible = summaries.filter((s) => s.model in FREE_TPM).map((s) => `${s.model}: ${s.tokensPerQuestion} tokens per question against a ceiling of ${Math.floor(FREE_TPM[s.model]! / FALLBACK_HEADROOM)} (free TPM ${FREE_TPM[s.model]} / ${FALLBACK_HEADROOM}) - ${s.tokensPerQuestion <= FREE_TPM[s.model]! / FALLBACK_HEADROOM ? "eligible as fallback" : "NOT eligible as fallback"}`);
  const mdFile = join(out, "compare.md");
  const md = [
    "| Model | Tools OK | Facts | Guard | Refusals | Hebrew | Judge /10 | p50 s | max s | Tok/question | Gates |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
    ...summaries.map(summaryLine), "",
    `- Date: ${new Date().toLocaleDateString("sv")}. Case set: ${values.tag} (${all.length} cases${values.trial ? ", trial: 2 on B" : ""}). Prompt hash: ${promptHash()}.`,
    `- Judges: ${[...judges].join("; ") || "none run"}. Judge errors: ${judgeErrors}.`,
    "- Agreement with hand labels: run `npm run judge -- --in evals/calibration.json` and write x/6 here.",
    `- Fallback eligibility: ${eligible.join("; ") || "not measured (needs a model with a known free TPM)"}.`,
    "- n = 1 run per case. A gap of one case is noise.",
    ...(failedLines.length ? ["- Failed cases:", ...failedLines.map((l) => `  - ${l}`)] : []),
  ].join("\n");
  writeFileSync(mdFile, md + "\n");
  console.log(`\n${md}\n\nwritten to ${mdFile}`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
