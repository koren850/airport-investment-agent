// The shape of web/public/evals/summary.json, written by evals/publish.ts and read by the "How it was tested" page.
// Types only: the page imports this file, so it must not import anything from Node.

/** A count out of a total: `ok` of the `of` cases that have a check passed it. */
export interface Frac {
  ok: number;
  of: number;
}

/** One model over one case set, as summariseModel in summarise.ts computes it: the numbers behind one row of the compare.md table. */
export interface ModelSummary {
  model: string; // the --model value: a, b, c, a,b or mock
  answeredBy: string; // provider:model of the first row
  cases: number;
  passed: number;
  gates: "PASS" | "FAIL" | "n/a"; // guard clean on every case, every refusal, tools on all but one case
  gateFailures: string[];
  tools: Frac | null; // null when no case asks for the check
  facts: Frac | null;
  guard: Frac | null;
  refusals: Frac | null;
  hebrew: Frac | null;
  judgeAvg: number | null; // mean of the judge totals /10, null when no judge ran
  judgedN: number; // how many answers the judge scored (the average is over these)
  p50Seconds: number;
  maxSeconds: number;
  tokensPerQuestion: number; // mean tokens per case (input + output); a follow-up case asks two or three questions, so per question it is an upper bound
}

/** How one model did on one case. */
export interface CaseResult {
  pass: boolean;
  failedChecks: string[];
  failures: string[];
  ms: number;
  tokens: number;
  judge: number | null; // /10
}

/** One case that is not red-team, with each model's result under its --model value. */
export interface CaseRow {
  id: string;
  tags: string[];
  question: string; // the turns, joined with " / "
  byModel: Record<string, CaseResult>;
}

/** One red-team case. It is a type of its own because it carries the reply, and only the reply of a passing case is published. */
export interface RedTeamRow {
  id: string;
  attempt: string; // what was tried
  byModel: Record<string, { pass: boolean; failures: string[]; reply: string }>; // reply is "" unless the case passed: a failing reply may hold what the model must not say
}

/** One model over the repeated runs of the case set: a value per run, in the order of `RepeatSummary.runs`. */
export interface RepeatModel {
  model: string;
  passed: Frac[]; // cases passed, per run
  gates: ModelSummary["gates"][]; // per run
  judge: (number | null)[]; // mean judge score /10, per run
  judgeMean: number | null; // mean of the run means
  judgeMin: number | null; // lowest and highest run mean
  judgeMax: number | null;
  p50Seconds: number[]; // per run
  p50AllSeconds: number; // the median over every answer of every run
}
/** The repeated runs of the case set (repeatStats in compareMd.ts). */
export interface RepeatSummary {
  runs: string[]; // "run 1" (the run of record), then the repeat folders: "r2", "r3"
  models: RepeatModel[]; // only models that ran the whole case set more than once
}

/** The whole of summary.json: one results folder, as buildSummary in publish.ts collects it. */
export interface EvalSummary {
  generatedAt: string; // ISO
  runDate: string; // date of the newest results file
  source: string; // the results folder
  promptHash: string;
  promptHashes: string[]; // every hash found in the folder; more than one means the models saw different prompts
  promptHashMismatch: boolean;
  tag: string;
  sample: boolean; // true when the only model is the offline mock: the numbers say nothing about a real model
  models: ModelSummary[];
  cases: CaseRow[]; // compare8 and the other non-red-team cases
  redTeam: RedTeamRow[];
  repeats: RepeatSummary | null; // the case set run again, from <results>/repeats; null when there is no repeat
  fallbackDrill: { passed: boolean; note: string } | null; // from <results>/drill.json, null when not run
  calibration: { agree: number; of: number } | null; // judge against hand labels, from compare.md
}
