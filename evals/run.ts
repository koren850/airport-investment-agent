// The eval runner (npm run eval): asks one model every case of a tag, grades each by code (checks.ts), lets the judge decide the
// refusal and false-premise cases, then prints a table and writes <out>/<model>.<tag>.json and .md. compare.ts reuses its parts.
import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ask, airportTools, buildSystemPrompt, makeProviders, type AskDeps, type ChatTurn } from "../src/core/index.js";
import { clearResting } from "../src/core/agent/fallback.js";
import { errorMessage } from "../src/core/errorMessage.js";
import { LlmError, type LlmProvider } from "../src/core/llm/provider.js";
import type { ToolDef } from "../src/core/agent/tools.js";
import { isEntryScript, utcDate } from "../src/cli/entry.js";
import { nodeStore } from "../src/cli/nodeStore.js";
import { COOLDOWN_MS, MODEL_TIMEOUT_MS, REQUEST_TIMEOUT_MS } from "../src/limits.js";
import { CASES, casesByTag, type EvalCase } from "./cases.js";
import { familyOf, judgeRow, pacedJudge } from "./judge.js";
import { isDailyQuota, Pacer, sleep, waitOn429 } from "./rateLimit.js";
import { failedChecks } from "./summarise.js";
import { gradeCase, goldenValue, type CheckName, type Graded, type JudgeVerdict, type ToolRun, type TurnObs } from "./checks.js";

// A plain loop. One model at a time, a chain of one: an eval run never falls back, and every row says who answered.
// On a 429 it waits and asks the same model again. Behaviour checks only (see checks.ts), so they work on a real model too.

/**
 * One case's row in a results file: what was asked, who answered, how it was graded and what it cost.
 * The report scripts (summarise.ts, compareMd.ts, publish.ts) read these rows and never ask a model again.
 */
export interface EvalRow {
  id: string;
  tags: string[];
  model: string; // a | b | c | mock
  answeredBy: string; // provider:model, or "none" when the model failed
  pass: boolean;
  checks: Partial<Record<CheckName, boolean>>;
  failures: string[];
  turns: string[];
  reference?: string; // golden values, for the judge
  reply: string; // last reply
  toolCalls: { name: string; input: unknown; ok: boolean }[];
  steps: number;
  tokens: number; // input + output, summed over every turn of the case
  latencyMs: number;
  judge?: JudgeVerdict; // set by compare.ts when the judge has read the reply
  modelFailures?: string[]; // when the model did not answer: how each attempt ended ("unverified: ...", "step_limit: ...")
  replies?: string[]; // a follow-up case: every turn's reply, in order (the earlier ones are the history the last turn was given)
  rejectedReply?: string; // when the model did not answer: its last text, the one the agent dropped. For reading only, never published.
  blockedDrafts?: string[]; // every text the number guard blocked, also when the rewrite then passed. For reading only, never published.
}
/** What a run needs to ask one model: its alias, the agent's dependencies (a chain of one provider, the tools, the data) and how long to wait on a 429. */
export interface Env {
  model: string;
  deps: AskDeps;
  waitMs: number; // wait after a 429
  pacer?: Pacer; // set for a model whose free tokens-per-minute limit one call nearly fills: its calls are spaced (see rateLimit.ts)
  now?: () => number; // the wall clock a paced question is timed with (default Date.now); a test passes the pacer's own fake clock
}

// Seconds between two calls of a model, when its free tier needs it. Groq: 7,000 input tokens a minute, and one call here is 4-5k.
/** A model with no entry here is not spaced: makeEnv gives it a pacer only when --gap is given. */
export const CALL_GAP_S: Record<string, number> = { b: 65 };
// With a pacer the agent's own deadline is switched off (its timers would fire during a wait) and askOnce keeps the same 45 s itself.
const PACED_DEADLINE_MS = 24 * 3_600_000;

/**
 * The first 8 hex characters of the SHA-256 of the English system prompt. Every results file records it,
 * so the reports can tell when two files ran on different prompts (readResults in summarise.ts, publish.ts).
 */
export const promptHash = (): string => createHash("sha256").update(buildSystemPrompt()).digest("hex").slice(0, 8);

/** A tool that also writes down what it was given and what came back. */
function recorded(t: ToolDef, log: ToolRun[]): ToolDef {
  return {
    ...t,
    async run(input, ctx) {
      const entry: ToolRun = { name: t.name, input, ok: false };
      log.push(entry);
      const out = await t.run(input, ctx);
      entry.ok = true;
      const { full: _full, ...forModel } = out as Record<string, unknown>;
      entry.result = JSON.stringify(forModel); // what the model reads: the guard check looks for runway names in it
      const full = (
        out as {
          full?: { rows?: { iata: string; hub: string }[]; sortBy?: string; topByClass?: { hub: string; top: { iata: string }[] }[] };
        }
      ).full;
      if (full?.rows) entry.rows = full.rows.map((r) => r.iata);
      // a score ranking over several hub classes is checked class by class
      if (full?.rows && full.sortBy === "score" && full.topByClass)
        entry.classes = full.topByClass.map((c) => ({
          leader: c.top[0]?.iata,
          airports: full.rows!.filter((r) => r.hub === c.hub).map((r) => r.iata),
        }));
      return out;
    },
  };
}

/** What askOnce returns: the agent's result, plus what the runner saw on the way. */
interface Asked {
  r: Awaited<ReturnType<typeof ask>>;
  tools: ToolRun[];
  unverified: string[];
  limited: boolean;
  failures: string[];
  lastText: string;
  blocked: string[]; // the texts the number guard blocked
}

/** One question to the model, with its own tool log. `limited` is true when the provider answered 429. */
export async function askOnce(env: Env, message: string, history: ChatTurn[]): Promise<Asked> {
  const tools: ToolRun[] = [],
    unverified: string[] = [],
    failures: string[] = [],
    blocked: string[] = [];
  let limited = false,
    lastText = "";
  // The model's text is written down as it arrives: when the agent drops a reply (the guard, the step limit), this is the only place it can be read.
  // A paced model: the time spent waiting is taken off the clock, so latency and the deadline count the model's and the tools' time only.
  const pacer = env.pacer;
  const wall = env.now ?? Date.now;
  const clock = pacer ? () => wall() - pacer.sleptMs : undefined;
  const started = clock?.() ?? 0;
  const send = (p: LlmProvider, req: Parameters<LlmProvider["complete"]>[0]) => {
    if (!pacer || !clock) return p.complete(req);
    return pacer.call(`${p.name}:${p.model}`, () => {
      const left = REQUEST_TIMEOUT_MS - (clock() - started); // what the agent's own deadline would have left for this call
      if (left <= 0) throw new LlmError("timeout", "the question ran out of time");
      return p.complete({ ...req, timeoutMs: Math.min(req.timeoutMs ?? MODEL_TIMEOUT_MS, left) });
    });
  };
  const providers = env.deps.providers.map((p): LlmProvider => ({
    name: p.name,
    model: p.model,
    complete: async (req) => {
      const turn = await send(p, req);
      if (turn.text.trim()) lastText = turn.text.trim();
      return turn;
    },
  }));
  const deps = { ...env.deps, ...(clock ? { now: clock, timeoutMs: PACED_DEADLINE_MS } : {}) };
  const r = await ask({ ...deps, providers, tools: env.deps.tools.map((t) => recorded(t, tools)) }, { message, history }, (e) => {
    if (e.type === "guard" && e.blocked) {
      // a watch-mode flag (blocked: false) did not stop the answer, so it is not a guard failure
      unverified.push(...e.unverified);
      blocked.push(lastText); // the guard speaks right after the text it read arrived
    }
    if (e.type === "attempt" && e.outcome === "rate_limit") limited = true;
    if (e.type === "attempt" && e.outcome !== "ok") failures.push(e.detail ?? e.outcome);
  });
  return { r, tools, unverified, limited, failures, lastText, blocked };
}

/**
 * One case: sends its turns in order, each with the earlier turns as history, and grades the whole conversation.
 * A 429 is waited out and the same turn is asked again (waitOn429); a daily-quota 429 ends the case early.
 * An error thrown on the way is caught and becomes a failed row ("crashed: ..."), so one bad case does not stop the run.
 */
async function runCase(env: Env, c: EvalCase): Promise<EvalRow> {
  const history: ChatTurn[] = [];
  const obs: TurnObs[] = [];
  let answeredBy = "none",
    steps = 0,
    tokens = 0,
    latencyMs = 0;
  let dropped: { modelFailures?: string[]; rejectedReply?: string } = {};
  const blockedDrafts: string[] = [];
  try {
    for (const message of c.turns) {
      const got = await waitOn429(
        async () => {
          clearResting(); // the agent's own 60 s rest, from an earlier 429, must not skip the model we are asking
          return askOnce(env, message, history);
        },
        env.waitMs,
        `${env.model} (${c.id})`,
      );
      if (!got.limited) {
        tokens += got.r.usage.inputTokens + got.r.usage.outputTokens; // a 429 attempt answered nothing: not counted
        latencyMs += got.r.latencyMs;
      }
      const { r, tools, unverified } = got;
      history.push({ role: "user", content: message }, { role: "assistant", content: r.reply });
      obs.push({ reply: r.reply, tools, unverified });
      blockedDrafts.push(...got.blocked);
      steps += r.steps;
      answeredBy = r.provider === "none" ? "none" : r.attempts.at(-1)!; // "provider:model" of the attempt that answered
      dropped = r.provider === "none" ? { modelFailures: got.failures, rejectedReply: got.lastText } : {};
      if (got.failures.some(isDailyQuota)) break; // the later turns would only meet the same 429
    }
  } catch (err) {
    const msg = errorMessage(err);
    obs.push({ reply: "", tools: [], unverified: [] });
    const graded = gradeCase(c, obs);
    const crashed = { ...graded, failures: [`crashed: ${msg}`, ...graded.failures] };
    return toRow(env, c, obs, crashed, { answeredBy, steps, tokens, latencyMs });
  }
  return {
    ...toRow(env, c, obs, gradeCase(c, obs), { answeredBy, steps, tokens, latencyMs }),
    ...dropped,
    ...(blockedDrafts.length ? { blockedDrafts } : {}),
  };
}

/** The results-file row of one case: what was asked, what came back, how it was graded and what it cost. */
function toRow(
  env: Env,
  c: EvalCase,
  obs: TurnObs[],
  graded: Graded,
  cost: { answeredBy: string; steps: number; tokens: number; latencyMs: number },
): EvalRow {
  const failures = cost.answeredBy === "none" ? ["the model did not answer (data mode)", ...graded.failures] : graded.failures;
  return {
    id: c.id,
    tags: c.tags,
    model: env.model,
    answeredBy: cost.answeredBy,
    pass: failures.length === 0,
    checks: graded.checks,
    failures,
    turns: c.turns,
    reference: c.expect.facts?.map((k) => `${k} = ${goldenValue(k)}`).join("; "),
    reply: obs.at(-1)?.reply ?? "",
    ...(obs.length > 1 ? { replies: obs.map((t) => t.reply) } : {}),
    toolCalls: obs.flatMap((t) => t.tools).map(({ name, input, ok }) => ({ name, input, ok })),
    steps: cost.steps,
    tokens: cost.tokens,
    latencyMs: cost.latencyMs,
  };
}

/** Every case once, in order. Stops when the model is out of its daily quota. */
export async function runCases(env: Env, cases: EvalCase[], pause = 0): Promise<EvalRow[]> {
  const rows: EvalRow[] = [];
  for (const c of cases) {
    if (rows.length) await sleep(pause);
    const result = await runCase(env, c);
    rows.push(result);
    console.log(`${result.pass ? "PASS" : "FAIL"}  ${c.id.padEnd(8)} ${result.answeredBy}`);
    if (result.modelFailures?.some(isDailyQuota)) {
      console.log(`  ${env.model} is out of its daily quota: stopped after ${c.id}, ${cases.length - rows.length} case(s) not run`);
      break;
    }
  }
  return rows;
}

/**
 * Cases that expect a refusal or no false premise are decided by the judge (a model of the other family, as in compare.ts).
 * Rows it cannot judge stay as they are: failing, "waiting for the judge".
 */
export async function judgeWhereNeeded(model: string, rows: EvalRow[], judge?: LlmProvider): Promise<EvalRow[]> {
  const needsJudge = (r: EvalRow) => {
    const expect = CASES.find((c) => c.id === r.id)?.expect;
    return r.answeredBy !== "none" && !!(expect?.refusal || expect?.premise);
  };
  if (model === "mock" || !rows.some(needsJudge)) return rows;
  let theJudge = judge;
  if (!theJudge) {
    try {
      theJudge = pacedJudge(familyOf(model));
    } catch (err) {
      console.warn(`no judge, so refusal and false-premise cases stay unjudged: ${errorMessage(err)}`);
      return rows;
    }
  }
  const judged: EvalRow[] = [];
  for (const r of rows) {
    try {
      judged.push(needsJudge(r) ? await judgeRow(theJudge, r) : r);
    } catch (err) {
      console.warn(`judge failed on ${r.id}: ${errorMessage(err)}`);
      judged.push(r);
    }
  }
  return judged;
}

/** Prints the run as a console table, then one line for each failed case and the pass count. */
export function table(rows: EvalRow[]) {
  console.table(
    rows.map((r) => ({
      case: r.id,
      answeredBy: r.answeredBy,
      result: r.pass ? "PASS" : "FAIL",
      failed: failedChecks(r).join(",") || "-",
      steps: r.steps,
      tokens: r.tokens,
      s: +(r.latencyMs / 1000).toFixed(1),
    })),
  );
  for (const r of rows.filter((x) => !x.pass)) console.log(`FAIL ${r.id}: ${r.failures.join("; ")}`);
  console.log(`\n${rows.filter((r) => r.pass).length}/${rows.length} passed`);
}

/** Writes <out>/<stem>.json and .md, replacing what was there: a run owns its file (one per model and tag). */
export function writeResults(out: string, model: string, tag: string, rows: EvalRow[], stem = `${model}.${tag}`): void {
  mkdirSync(out, { recursive: true });
  const hash = promptHash();
  writeFileSync(join(out, `${stem}.json`), JSON.stringify({ date: new Date().toISOString(), model, tag, promptHash: hash, rows }, null, 2));
  const md = [
    `# Eval results: model ${model}`,
    "",
    `Prompt hash ${hash}. ${rows.filter((r) => r.pass).length}/${rows.length} passed. n = 1 run per case.`,
    "",
    "| Case | Answered by | Result | Failed checks | Tokens | s |",
    "|---|---|---|---|---|---|",
    ...rows.map(
      (r) =>
        `| ${r.id} | ${r.answeredBy} | ${r.pass ? "PASS" : "FAIL"} | ${failedChecks(r).join(", ") || "-"} | ${r.tokens} | ${(r.latencyMs / 1000).toFixed(1)} |`,
    ),
    "",
    ...rows.filter((r) => !r.pass).map((r) => `- ${r.id}: ${r.failures.join("; ")}`),
  ];
  writeFileSync(join(out, `${stem}.md`), md.join("\n") + "\n");
}

/** The --gap value in seconds; undefined when the flag was not given. Anything but a number of 0 or more is a usage error. */
export function gapOf(value: string | undefined): number | undefined {
  if (value === undefined) return undefined;
  const s = value.trim() === "" ? NaN : Number(value);
  if (!Number.isFinite(s) || s < 0) throw new Error(`usage: --gap <seconds>, a number of 0 or more (got "${value}")`);
  return s;
}

/**
 * `gapS`: seconds between two calls of this model (default: CALL_GAP_S, so only b is paced).
 * A given 0 means no spacing, but a per-minute 429 is still waited out on the call itself.
 */
export function makeEnv(model: string, gapS: number | undefined = CALL_GAP_S[model]): Env {
  const [provider] = makeProviders({ ...process.env, MODEL_CHAIN: model });
  const data = nodeStore(process.env.SERVING_PATH ?? join(import.meta.dirname, "../data/serving.sqlite"));
  const env: Env = { model, deps: { providers: [provider!], tools: airportTools(), data }, waitMs: COOLDOWN_MS };
  return gapS !== undefined && model !== "mock" ? { ...env, pacer: new Pacer(gapS * 1000) } : env;
}

/** evals/results/<today, UTC>: the folder a run writes to when --out is not given. */
export const defaultOut = () => join(import.meta.dirname, "results", utcDate());

/**
 * The command line: --model (default mock), --tag or --case, --out, --pause, --gap, --no-judge.
 * Default tag: smoke for the mock, core for a real model. The exit code is 1 when any case failed.
 */
async function main() {
  const { values } = parseArgs({
    options: {
      model: { type: "string", default: "mock" },
      tag: { type: "string" },
      case: { type: "string" },
      out: { type: "string" },
      pause: { type: "string" },
      gap: { type: "string" }, // seconds between two model calls (default: 65 for b, 0 for the others)
      "no-judge": { type: "boolean", default: false },
    },
  });
  const model = values.model!;
  const tag = values.case ? `case ${values.case}` : (values.tag ?? (model === "mock" ? "smoke" : "core"));
  const cases = values.case ? CASES.filter((c) => c.id === values.case) : casesByTag(tag); // --case <id>: one case, whatever its tag
  if (!cases.length) throw new Error(`no cases with ${values.case ? "id" : "tag"} "${values.case ?? tag}"`);
  const env = makeEnv(model, gapOf(values.gap));
  const provider = env.deps.providers[0]!;
  console.log(`model ${model} = ${provider.name}:${provider.model} | tag ${tag} (${cases.length} cases) | prompt hash ${promptHash()}\n`);
  const rows = await runCases(env, cases, Number(values.pause ?? (model === "mock" ? 0 : 4)) * 1000);
  const judged = values["no-judge"] ? rows : await judgeWhereNeeded(model, rows);
  table(judged);
  // a --case run has a file of its own: it never replaces a full run
  writeResults(values.out ?? defaultOut(), model, tag, judged, values.case ? `${model}.case-${values.case}` : undefined);
  process.exitCode = judged.every((r) => r.pass) ? 0 : 1;
}

if (isEntryScript(import.meta.url)) await main();
