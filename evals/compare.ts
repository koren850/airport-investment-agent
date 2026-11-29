// npm run compare: runs one case set on the candidate models, has each answer judged, and writes compare.md for the results folder.
import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { isEntryScript } from "../src/cli/entry.js";
import { errorMessage } from "../src/core/errorMessage.js";
import { compareMd } from "./compareMd.js";
import { familyOf, judgeRow, pacedJudge } from "./judge.js";
import { casesByTag } from "./cases.js";
import { defaultOut, gapOf, makeEnv, promptHash, runCases, table, writeResults } from "./run.js";

// Runs the compare8 cases on the three candidates (B first: it is the slowest) and writes compare.md.
// A model answers, a model of another family judges. n = 1 run per case, so a gap of one case is noise.
// Each model run replaces <out>/<model>.<tag>.json; compare.md is then written from the files in <out> (compareMd.ts).
// --md-only writes compare.md again and calls no model. --judge gemini|gptoss: one judge for every model of this run.
// A repeat of the case set goes to a folder of its own, so it never replaces run 1: --out evals/results/final/repeats/r2 --model a.

/** The command line (the flags are in the notes above). The models run one after the other, and each writes its results file before the next starts. */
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
      judge: { type: "string" },
      "md-only": { type: "boolean", default: false },
    },
  });
  const gap = gapOf(values.gap);
  const out = values.out ?? defaultOut();
  if (values["md-only"]) return writeMd(out, values.tag!);
  if (values.judge && values.judge !== "gemini" && values.judge !== "gptoss") throw new Error("usage: --judge gemini|gptoss");
  const all = casesByTag(values.tag!);
  const models = values.model ? [values.model] : ["b", "a", "c"]; // --model mock: one run, no judge
  let judgeErrors = 0;

  for (const model of models) {
    const cases = values.trial && model === "b" ? all.slice(0, 2) : all;
    const env = makeEnv(model, model === "b" ? gap : undefined);
    console.log(
      `\n== ${model}: ${env.deps.providers[0]!.name}:${env.deps.providers[0]!.model}, ${cases.length} cases, prompt hash ${promptHash()}` +
        (env.pacer?.gapMs ? `, one call every ${env.pacer.gapMs / 1000}s` : ""),
    );
    const rows = await runCases(env, cases, Number(values.pause ?? (model === "mock" ? 0 : 4)) * 1000);
    let judged = rows;
    if (model !== "mock" && !values["no-judge"]) {
      const judge = pacedJudge(familyOf(model), values.judge);
      judged = [];
      for (const r of rows) {
        if (r.answeredBy === "none") {
          judged.push(r);
          continue;
        } // the model gave no answer: nothing to judge
        try {
          judged.push(await judgeRow(judge, r));
        } catch (err) {
          console.warn(`judge failed on ${r.id}: ${errorMessage(err)}`);
          judged.push(r);
          judgeErrors++;
        }
      }
    }
    table(judged);
    writeResults(out, model, values.tag!, judged);
  }
  if (judgeErrors) console.warn(`${judgeErrors} answer(s) were not judged`);

  writeMd(out, values.tag!);
}

/** Writes <out>/compare.md from the files in the folder and prints it. Calls no model. */
function writeMd(out: string, tag: string): void {
  const mdFile = join(out, "compare.md");
  const md = compareMd(out, tag);
  writeFileSync(mdFile, md + "\n");
  console.log(`\n${md}\n\nwritten to ${mdFile}`);
}

if (isEntryScript(import.meta.url)) await main();
