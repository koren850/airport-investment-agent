import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { isEntryScript, utcDate } from "../src/cli/entry.js";
import { familyOf, judgeFor, judgeRow } from "./judge.js";
import { casesByTag } from "./cases.js";
import { Pacer, pacedProvider } from "./rateLimit.js";
import { defaultOut, makeEnv, promptHash, runCases, table, writeResults } from "./run.js";
import { forTag, readCalibration, readResults, summariseAll, summaryLine } from "./summarise.js";

// Runs the compare8 cases on the three candidates (B first: it is the slowest) and writes compare.md.
// A model answers, a model of another family judges. n = 1 run per case, so a gap of one case is noise.
// Each model run replaces <out>/<model>.<tag>.json; compare.md is then written from every results file in <out>.

const FREE_TPM = { b: 7000 } as Record<string, number>; // Groq free tier, as its 429 says ("Limit 7000"); models A and C have no entry, so they are not throttled
const FALLBACK_HEADROOM = 1.5;

async function main() {
  const { values } = parseArgs({
    options: {
      tag: { type: "string", default: "compare8" },
      out: { type: "string" },
      model: { type: "string" },
      trial: { type: "boolean", default: false },
      pause: { type: "string" },
      gap: { type: "string" }, // seconds between two calls of b (default 65: Groq's free tokens-per-minute limit)
      "no-judge": { type: "boolean", default: false },
    },
  });
  const out = values.out ?? defaultOut();
  const all = casesByTag(values.tag!);
  const models = values.model ? [values.model] : ["b", "a", "c"]; // --model mock: one run, no judge
  const judges = new Set<string>();
  let judgeErrors = 0;

  for (const model of models) {
    const cases = values.trial && model === "b" ? all.slice(0, 2) : all;
    const env = makeEnv(model, values.gap === undefined || model !== "b" ? undefined : Number(values.gap));
    console.log(
      `\n== ${model}: ${env.deps.providers[0]!.name}:${env.deps.providers[0]!.model}, ${cases.length} cases, prompt hash ${promptHash()}` +
        (env.pacer ? `, one call every ${env.pacer.gapMs / 1000}s` : ""),
    );
    const rows = await runCases(env, cases, Number(values.pause ?? (model === "mock" ? 0 : 4)) * 1000);
    let judged = rows;
    if (model !== "mock" && !values["no-judge"]) {
      const found = judgeFor(familyOf(model));
      // The Groq judge reads eight answers in a row: a per-minute 429 waits what Groq asks for and sends the same answer again.
      const judge = found.name === "groq" ? pacedProvider(found, new Pacer(0)) : found;
      judges.add(`${judge.name}:${judge.model} judges ${model}`);
      judged = [];
      for (const r of rows) {
        if (r.answeredBy === "none") {
          judged.push(r);
          continue;
        } // the model gave no answer: nothing to judge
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
  const summaries = summariseAll(files, values.tag!, all.length);
  const failedLines = files.flatMap((f) =>
    forTag(f.rows, values.tag!)
      .filter((r) => !r.pass)
      .map((r) => `${f.model} ${r.id}: ${r.failures.join("; ")}`),
  );
  const eligible = summaries
    .filter((s) => s.model in FREE_TPM)
    .map((s) => {
      const freeTpm = FREE_TPM[s.model]!;
      const ceiling = freeTpm / FALLBACK_HEADROOM;
      return (
        `${s.model}: ${s.tokensPerQuestion} tokens per question against a ceiling of ${Math.floor(ceiling)} (free TPM ${freeTpm} / ${FALLBACK_HEADROOM}) - ` +
        (s.tokensPerQuestion <= ceiling ? "eligible as fallback" : "NOT eligible as fallback")
      );
    });
  const mdFile = join(out, "compare.md"),
    cal = readCalibration(out);
  const used = files.flatMap((f) => f.files);
  const hashes = new Set(used.map((f) => f.promptHash));
  const md = [
    "| Model | Tools OK | Facts | Guard | Refusals | Hebrew | Judge /10 | p50 s | max s | Tok/question | Gates |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
    ...summaries.map(summaryLine),
    "",
    `- Date: ${utcDate()} (UTC). Case set: ${values.tag} (${all.length} cases${values.trial ? ", trial: 2 on B" : ""}).`,
    `- Files: ${used.map((f) => `${f.name} (tag ${f.tag}, ${f.date.slice(0, 16)}Z, prompt ${f.promptHash})`).join("; ")}.`,
    ...(hashes.size > 1 ? [`- WARNING: these files ran different prompts (${[...hashes].join(", ")}): not like for like.`] : []),
    `- Judges: ${[...judges].join("; ") || "none run"}. Judge errors: ${judgeErrors}.`,
    cal
      ? `- Agreement with hand labels: ${cal.agree}/${cal.of}.`
      : "- Agreement with hand labels: not run yet (`npm run judge -- --in evals/calibration.json --calibrate <out>`).",
    `- Fallback eligibility: ${eligible.join("; ") || "not measured (needs a model with a known free TPM)"}.`,
    "- n = 1 run per case. A gap of one case is noise.",
    ...(failedLines.length ? ["- Failed cases:", ...failedLines.map((l) => `  - ${l}`)] : []),
  ].join("\n");
  writeFileSync(mdFile, md + "\n");
  console.log(`\n${md}\n\nwritten to ${mdFile}`);
}

if (isEntryScript(import.meta.url)) await main();
