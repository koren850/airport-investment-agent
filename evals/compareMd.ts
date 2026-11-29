// Builds the text of compare.md: the model table, the notes under it and the repeated-runs section.
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { casesByTag } from "./cases.js";
import type { Drill } from "./drill.js";
import { familyOf, judgeIdFor } from "./judge.js";
import type { EvalRow } from "./run.js";
import { forTag, mean, median, readCalibration, readResults, round1, summariseAll, summaryLine, type ModelResults } from "./summarise.js";
import type { ModelSummary, RepeatSummary } from "./summaryTypes.js";

// compare.md, written from the files of a results folder and nothing else: no model is called, so `npm run compare -- --md-only`
// can write it again at any time (after a calibration, a drill or a repeat run) and it cannot go stale.
//   <out>/<model>.<tag>.json   the run the pick was made on (run 1)
//   <out>/repeats/<name>/      the same cases run again, one folder per repeat (r2, r3): never joined into run 1
//   <out>/calibration.json     judge against hand labels
//   <out>/drill.json           the fallback drill

const FREE_TPM = { b: 7000 } as Record<string, number>; // Groq free tier, as its 429 says ("Limit 7000"); models A and C have no entry, so they are not throttled
// A fallback model must fit one question in its free tokens-per-minute limit with room to spare: tokens per question <= limit / this.
const FALLBACK_HEADROOM = 1.5;

/** The rows of `tag` a model has in one folder, red-team rows left out. */
const tagRows = (m: ModelResults, tag: string): EvalRow[] =>
  forTag(
    m.rows.filter((r) => !r.tags.includes("redteam")),
    tag,
  );

/** Who judged a model's rows: the judge each row names, or (rows from before rows named it) the one the cross-family rule picks. */
const judgesOf = (model: string, rows: EvalRow[]): string[] => [
  ...new Set(rows.filter((r) => r.judge).map((r) => r.judge!.by ?? judgeIdFor(familyOf(model)))),
];

/** One run of the case set, read from one folder: run 1 or one repeat. */
export interface RunSet {
  name: string; // "run 1", "r2", "r3"
  models: ModelResults[];
}

/** Run 1 (the folder itself) and every repeat folder under <dir>/repeats, in name order. */
export function readRuns(dir: string): RunSet[] {
  const repeats = join(dir, "repeats");
  const names = existsSync(repeats)
    ? readdirSync(repeats)
        .filter((n) => statSync(join(repeats, n)).isDirectory())
        .sort()
    : [];
  return [{ name: "run 1", models: readResults(dir) }, ...names.map((name) => ({ name, models: readResults(join(repeats, name)) }))];
}

const fixed1 = (x: number) => x.toFixed(1);

/** One model's complete run of the case set, with its summary and the prompt hash of its newest file. */
interface RunOfModel {
  run: string;
  rows: EvalRow[];
  summary: ModelSummary;
  hash: string;
}
/** Every complete run of the case set, by model; only models with more than one. An incomplete run is not a repeat of the set. */
function repeatedRuns(runs: RunSet[], tag: string): [string, RunOfModel[]][] {
  const size = casesByTag(tag).length;
  const perModel = new Map<string, RunOfModel[]>();
  for (const run of runs) {
    const summaries = summariseAll(run.models, tag, size);
    for (const [i, m] of run.models.entries()) {
      const rows = tagRows(m, tag);
      if (rows.length < size) continue;
      perModel.set(m.model, [
        ...(perModel.get(m.model) ?? []),
        { run: run.name, rows, summary: summaries[i]!, hash: m.files.at(-1)!.promptHash },
      ]);
    }
  }
  return [...perModel].filter(([, r]) => r.length > 1);
}

/** The repeated runs as numbers: what compare.md prints and what the page shows. Null when no model has a repeat. */
export function repeatStats(runs: RunSet[], tag: string): RepeatSummary | null {
  const repeated = repeatedRuns(runs, tag);
  if (!repeated.length) return null;
  const used = new Set(repeated.flatMap(([, r]) => r.map((x) => x.run)));
  return {
    runs: runs.map((x) => x.name).filter((n) => used.has(n)),
    models: repeated.map(([model, r]) => {
      const judge = r.map((x) => x.summary.judgeAvg);
      const scored = judge.filter((x): x is number => x !== null);
      const p50Seconds = r.map((x) => x.summary.p50Seconds);
      return {
        model,
        passed: r.map((x) => ({ ok: x.summary.passed, of: x.summary.cases })),
        gates: r.map((x) => x.summary.gates),
        judge,
        judgeMean: scored.length ? round1(mean(scored)) : null,
        judgeMin: scored.length ? Math.min(...scored) : null,
        judgeMax: scored.length ? Math.max(...scored) : null,
        p50Seconds,
        p50AllSeconds: round1(median(r.flatMap((x) => x.rows.map((row) => row.latencyMs / 1000)))),
      };
    }),
  };
}

/**
 * The repeated-runs section: for every model that ran the whole case set at least twice, each run's own numbers side by side,
 * then every case with its pass count and its judge scores. Empty when no model has a repeat.
 */
export function repeatsSection(runs: RunSet[], tag: string): string[] {
  const repeated = repeatedRuns(runs, tag);
  if (!repeated.length) return [];

  const stats = new Map(repeatStats(runs, tag)?.models.map((m) => [m.model, m]));
  const list = <T>(xs: T[], show: (x: T) => string) => xs.map(show).join(", ");
  const modelLines = repeated.map(([model, r]) => {
    const m = stats.get(model)!;
    const cells = [
      model,
      String(r.length),
      list(m.passed, (f) => `${f.ok}/${f.of}`),
      list(r, (x) => (x.summary.gates === "FAIL" ? `FAIL (${x.summary.gateFailures.join("+")})` : x.summary.gates)),
      list(r, (x) => (x.summary.facts ? `${x.summary.facts.ok}/${x.summary.facts.of}` : "-")),
      list(
        m.judge.filter((x) => x !== null),
        fixed1,
      ) || "-",
      m.judgeMean === null ? "-" : `${fixed1(m.judgeMean)} (${fixed1(m.judgeMin!)}-${fixed1(m.judgeMax!)})`,
      list(m.p50Seconds, fixed1),
      `${fixed1(m.p50AllSeconds)} (${fixed1(Math.min(...m.p50Seconds))}-${fixed1(Math.max(...m.p50Seconds))})`,
    ];
    return `| ${cells.join(" | ")} |`;
  });

  const models = repeated.map(([model]) => model);
  const ids = casesByTag(tag).map((c) => c.id);
  const caseLines = ids.map((id) => {
    const cells = repeated.flatMap(([, r]) => {
      const rows = r.map((x) => x.rows.find((row) => row.id === id)).filter((x): x is EvalRow => !!x);
      const scores = rows
        .map((row) => (row.answeredBy !== "none" ? row.judge?.total : undefined))
        .filter((x): x is number => x !== undefined);
      return [
        `${rows.filter((row) => row.pass).length}/${rows.length}`,
        scores.length ? `${scores.join(", ")} (${fixed1(round1(mean(scores)))})` : "-",
      ];
    });
    return `| ${[id, ...cells].join(" | ")} |`;
  });

  const n = Math.min(...repeated.map(([, r]) => r.length));
  const judges = repeated.map(
    ([model, r]) =>
      `${
        judgesOf(
          model,
          r.flatMap((x) => x.rows),
        ).join(" and ") || "no judge"
      } judged ${model}`,
  );
  const oneJudge =
    new Set(
      repeated.flatMap(([model, r]) =>
        judgesOf(
          model,
          r.flatMap((x) => x.rows),
        ),
      ),
    ).size === 1;
  const hashes = new Set(repeated.flatMap(([, r]) => r.map((x) => x.hash)));
  const failed = repeated.flatMap(([model, r]) =>
    r.flatMap((x) => x.rows.filter((row) => !row.pass).map((row) => `${model} ${x.run} ${row.id}: ${row.failures.join("; ")}`)),
  );
  return [
    "",
    `## Repeated runs (n = ${n} per case)`,
    "",
    `Runs: ${runs.map((x) => x.name).join(", ")}. Values of the runs are listed in that order. Run 1 is the table above; a repeat never replaces it.`,
    "",
    "| Model | Runs | Passed, per run | Gates, per run | Facts, per run | Judge /10, per run | Judge mean (range of run means) | p50 s, per run | p50 s over all cases (range of run p50) |",
    "|---|---|---|---|---|---|---|---|---|",
    ...modelLines,
    "",
    `| Case | ${models.map((m) => `${m} passed | ${m} judge scores (mean)`).join(" | ")} |`,
    `|---|${models.map(() => "---|---|").join("")}`,
    ...caseLines,
    "",
    `- Judges: ${judges.join("; ")}. ${oneJudge ? "One judge for every model here, so the scores are comparable." : "NOT one judge: the scores of these models are not comparable."}`,
    ...(hashes.size > 1 ? [`- WARNING: the runs used different prompts (${[...hashes].join(", ")}): not like for like.`] : []),
    ...(failed.length ? ["- Failed cases, any run:", ...failed.map((l) => `  - ${l}`)] : ["- Failed cases, any run: none."]),
  ];
}

/** The whole of compare.md for a results folder. */
export function compareMd(out: string, tag: string): string {
  const all = casesByTag(tag);
  const files = readResults(out);
  const summaries = summariseAll(files, tag, all.length);
  const rowsOf = (m: ModelResults) => tagRows(m, tag);
  const failedLines = files.flatMap((f) =>
    rowsOf(f)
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
  const used = files.flatMap((f) => f.files);
  const hashes = new Set(used.map((f) => f.promptHash));
  const newest =
    used
      .map((f) => f.date)
      .sort()
      .at(-1) ?? "";
  const judges = files.flatMap((f) => judgesOf(f.model, rowsOf(f)).map((j) => `${j} judges ${f.model}`));
  const unjudged = files.flatMap((f) => rowsOf(f).filter((r) => r.answeredBy !== "none" && !r.judge && f.model !== "mock")).length;
  const cal = readCalibration(out);
  const drillFile = join(out, "drill.json");
  const drill = existsSync(drillFile) ? (JSON.parse(readFileSync(drillFile, "utf8")) as Drill) : null;
  return [
    "| Model | Tools OK | Facts | Guard | Refusals | Hebrew | Judge /10 | p50 s | max s | Tok/question | Gates |",
    "|---|---|---|---|---|---|---|---|---|---|---|",
    ...summaries.map((s) => summaryLine(s, all.length)),
    "",
    `- Date of the newest results file: ${newest.slice(0, 10)} (UTC). Case set: ${tag} (${all.length} cases).`,
    `- Files: ${used.map((f) => `${f.name} (tag ${f.tag}, ${f.date.slice(0, 16)}Z, prompt ${f.promptHash})`).join("; ")}.`,
    ...(hashes.size > 1 ? [`- WARNING: these files ran different prompts (${[...hashes].join(", ")}): not like for like.`] : []),
    `- Judges: ${judges.join("; ") || "none run"}. Answers without a judge score: ${unjudged}.`,
    cal
      ? `- Agreement with hand labels: ${cal.agree}/${cal.of}.`
      : "- Agreement with hand labels: not run yet (`npm run judge -- --in evals/calibration.json --calibrate <out>`).",
    `- Fallback eligibility: ${eligible.join("; ") || "not measured (needs a model with a known free TPM)"}.`,
    drill ? `- Fallback drill: ${drill.passed ? "passed" : "FAILED"}. ${drill.note}` : "- Fallback drill: not run yet (`npm run drill`).",
    "- n = 1 run per case in this table. A gap of one case is noise.",
    ...(failedLines.length ? ["- Failed cases:", ...failedLines.map((l) => `  - ${l}`)] : []),
    ...repeatsSection(readRuns(out), tag),
  ].join("\n");
}
