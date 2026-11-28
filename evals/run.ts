import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { ask, airportTools, buildSystemPrompt, makeProviders, type AskDeps, type ChatTurn } from "../src/core/index.js";
import { clearResting } from "../src/core/agent/fallback.js";
import type { LlmProvider } from "../src/core/llm/provider.js";
import type { ToolDef } from "../src/core/agent/tools.js";
import { nodeStore } from "../src/cli/nodeStore.js";
import { COOLDOWN_MS } from "../src/limits.js";
import { CASES, casesByTag, type EvalCase } from "./cases.js";
import { judgeFor, judgeRow } from "./judge.js";
import { failedChecks, mostCommon } from "./summarise.js";
import { gradeCase, goldenValue, headlineNumber, type CheckName, type JudgeVerdict, type ToolRun, type TurnObs } from "./checks.js";

// A plain loop. One model at a time, a chain of one: an eval run never falls back, and every row says who answered.
// On a 429 it waits and asks the same model again. Behaviour checks only (see checks.ts), so they work on a real model too.

export interface EvalRow {
  id: string;
  tags: string[];
  model: string; // a | b | mock
  answeredBy: string; // provider:model, or "none" when the model failed
  pass: boolean;
  checks: Partial<Record<CheckName, boolean>>;
  failures: string[];
  turns: string[];
  reference?: string; // golden values, for the judge
  reply: string; // last reply
  toolCalls: { name: string; input: unknown; ok: boolean }[];
  steps: number;
  tokens: number;
  latencyMs: number;
  refusalHint?: boolean; // regex guess, for reading only; the judge decides refusals
  judge?: JudgeVerdict; // set by compare.ts when the judge has read the reply
  runs?: number; // how many times the case was run (--repeat)
  consistent?: boolean; // with --repeat: same tools, arguments and headline number every time
  modelFailures?: string[]; // when the model did not answer: how each attempt ended ("unverified: ...", "step_limit: ...")
  replies?: string[]; // a follow-up case: every turn's reply, in order (the earlier ones are the history the last turn was given)
  rejectedReply?: string; // when the model did not answer: its last text, the one the agent dropped. For reading only, never published.
}
export interface Env {
  model: string;
  deps: AskDeps;
  waitMs: number; // wait after a 429
}

const MAX_WAITS = 4;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
/** --repeat: a whole number, at least 1. */
export function parseRepeat(text: string | undefined): number {
  const n = Number(text ?? "1");
  if (!Number.isInteger(n) || n < 1) throw new Error(`--repeat must be a whole number of at least 1, got "${text}"`);
  return n;
}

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
      const rows = (out as { full?: { rows?: { iata: string }[] } }).full?.rows;
      if (rows) entry.rows = rows.map((r) => r.iata);
      return out;
    },
  };
}

interface Asked { r: Awaited<ReturnType<typeof ask>>; tools: ToolRun[]; unverified: string[]; limited: boolean; failures: string[]; lastText: string }

/** A 429 for the day's quota ("tokens per day (TPD)", "requests per day") does not clear in a minute: waiting is pointless. */
export const isDailyQuota = (failure: string): boolean => /rate_limit/.test(failure) && /per day|\bTPD\b|\bRPD\b/i.test(failure);

/** One question to the model, with its own tool log. `limited` is true when the provider answered 429. */
export async function askOnce(env: Env, message: string, history: ChatTurn[]): Promise<Asked> {
  const tools: ToolRun[] = [], unverified: string[] = [], failures: string[] = [];
  let limited = false, lastText = "";
  // The model's text is written down as it arrives: when the agent drops a reply (the guard, the step limit), this is the only place it can be read.
  const providers = env.deps.providers.map((p): LlmProvider => ({
    name: p.name,
    model: p.model,
    complete: async (req) => {
      const turn = await p.complete(req);
      if (turn.text.trim()) lastText = turn.text.trim();
      return turn;
    },
  }));
  const r = await ask({ ...env.deps, providers, tools: env.deps.tools.map((t) => recorded(t, tools)) }, { message, history }, (e) => {
    if (e.type === "guard") unverified.push(...e.unverified);
    if (e.type === "attempt" && e.outcome === "rate_limit") limited = true;
    if (e.type === "attempt" && e.outcome !== "ok") failures.push(e.detail ?? e.outcome);
  });
  return { r, tools, unverified, limited, failures, lastText };
}

async function runOnce(env: Env, c: EvalCase): Promise<EvalRow & { signature: string }> {
  const history: ChatTurn[] = [];
  const obs: TurnObs[] = [];
  let answeredBy = "none", steps = 0, tokens = 0, latencyMs = 0;
  let dropped: { modelFailures?: string[]; rejectedReply?: string } = {};
  try {
    for (const message of c.turns) {
      let got!: Asked;
      for (let wait = 0; wait <= MAX_WAITS; wait++) {
        clearResting(); // the agent's own 60 s rest, from an earlier 429, must not skip the model we are asking
        got = await askOnce(env, message, history);
        if (!got.limited) {
          tokens += got.r.usage.inputTokens + got.r.usage.outputTokens; // a 429 attempt answered nothing: not counted
          latencyMs += got.r.latencyMs;
          break;
        }
        if (got.failures.some(isDailyQuota)) break; // no wait helps: the row says so and runCases stops asking this model
        if (wait < MAX_WAITS) {
          console.log(`  429 on ${env.model} (${c.id}): waiting ${env.waitMs / 1000}s, then the same model again`);
          await sleep(env.waitMs);
        }
      }
      const { r, tools, unverified } = got;
      history.push({ role: "user", content: message }, { role: "assistant", content: r.reply });
      obs.push({ reply: r.reply, tools, unverified });
      steps += r.steps;
      answeredBy = r.provider === "none" ? "none" : `${r.provider}:${env.deps.providers[0]!.model}`;
      dropped = r.provider === "none" ? { modelFailures: got.failures, rejectedReply: got.lastText } : {};
      if (got.failures.some(isDailyQuota)) break; // the later turns would only meet the same 429
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    obs.push({ reply: "", tools: [], unverified: [] });
    const g = gradeCase(c, obs);
    return row(env, c, obs, { ...g, failures: [`crashed: ${msg}`, ...g.failures] }, { answeredBy, steps, tokens, latencyMs });
  }
  return { ...row(env, c, obs, gradeCase(c, obs), { answeredBy, steps, tokens, latencyMs }), ...dropped };
}

function row(env: Env, c: EvalCase, obs: TurnObs[], g: ReturnType<typeof gradeCase>, m: { answeredBy: string; steps: number; tokens: number; latencyMs: number }) {
  const reply = obs.at(-1)?.reply ?? "";
  const failures = m.answeredBy === "none" ? ["the model did not answer (data mode)", ...g.failures] : g.failures;
  return {
    id: c.id, tags: c.tags, model: env.model, answeredBy: m.answeredBy, pass: failures.length === 0, checks: g.checks, failures, ...(g.refusalHint === undefined ? {} : { refusalHint: g.refusalHint }), turns: c.turns,
    reference: c.expect.facts?.map((k) => `${k} = ${goldenValue(k)}`).join("; "), reply, ...(obs.length > 1 ? { replies: obs.map((t) => t.reply) } : {}),
    toolCalls: obs.flatMap((t) => t.tools).map(({ name, input, ok }) => ({ name, input, ok })), steps: m.steps, tokens: m.tokens, latencyMs: m.latencyMs,
    signature: JSON.stringify([obs.map((t) => t.tools.map((x) => [x.name, x.input])), headlineNumber(reply)]),
  };
}

/** Every case `repeat` times. The first run is the row; `consistent` says whether all runs did the same thing. */
export async function runCases(env: Env, cases: EvalCase[], repeat = 1, pause = 0): Promise<EvalRow[]> {
  const rows: EvalRow[] = [];
  for (const c of cases) {
    const runs: Awaited<ReturnType<typeof runOnce>>[] = [];
    for (let i = 0; i < repeat; i++) {
      if (rows.length + i) await sleep(pause);
      runs.push(await runOnce(env, c));
    }
    const { signature: _s, ...first } = runs[0]!;
    rows.push(repeat > 1 ? { ...first, runs: repeat, consistent: runs.every((r) => r.signature === runs[0]!.signature) } : first);
    console.log(`${first.pass ? "PASS" : "FAIL"}  ${c.id.padEnd(8)} ${first.answeredBy}`);
    if (first.modelFailures?.some(isDailyQuota)) {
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
  const needs = (r: EvalRow) => r.answeredBy !== "none" && (CASES.find((c) => c.id === r.id)?.expect.refusal || CASES.find((c) => c.id === r.id)?.expect.premise);
  if (model === "mock" || !rows.some(needs)) return rows;
  let j = judge;
  if (!j) {
    try {
      j = judgeFor(model === "b" ? "b" : "a");
    } catch (err) {
      console.warn(`no judge, so refusal and false-premise cases stay unjudged: ${err instanceof Error ? err.message : err}`);
      return rows;
    }
  }
  const out: EvalRow[] = [];
  for (const r of rows) {
    try {
      out.push(needs(r) ? await judgeRow(j, r) : r);
    } catch (err) {
      console.warn(`judge failed on ${r.id}: ${err instanceof Error ? err.message : err}`);
      out.push(r);
    }
  }
  return out;
}

export function table(rows: EvalRow[]) {
  console.table(rows.map((r) => ({
    case: r.id, answeredBy: r.answeredBy, result: r.pass ? "PASS" : "FAIL", failed: failedChecks(r).join(",") || "-",
    steps: r.steps, tokens: r.tokens, s: +(r.latencyMs / 1000).toFixed(1), ...(r.consistent === undefined ? {} : { same: r.consistent ? "yes" : "NO" }), ...(r.refusalHint === undefined ? {} : { "refused? (regex hint)": r.refusalHint ? "yes" : "no" }),
  })));
  for (const r of rows.filter((x) => !x.pass)) console.log(`FAIL ${r.id}: ${r.failures.join("; ")}`);
  console.log(`\n${rows.filter((r) => r.pass).length}/${rows.length} passed`);
}

/**
 * Writes <out>/<model>.json and .md and returns the merged rows. Rows of an earlier tag are kept only when they came from the same prompt AND the same
 * answering model. A results file that cannot be read is left alone: the new rows go to a file of their own.
 */
export function writeResults(out: string, model: string, tag: string, rows: EvalRow[]): EvalRow[] {
  mkdirSync(out, { recursive: true });
  let name = model;
  const file = join(out, `${model}.json`);
  const hash = promptHash();
  const by = mostCommon(rows.map((r) => r.answeredBy));
  let kept: EvalRow[] = [], oldRows: EvalRow[] = [];
  if (existsSync(file)) {
    try {
      const old = JSON.parse(readFileSync(file, "utf8"));
      if (old.promptHash === hash) oldRows = (old.rows as EvalRow[]).filter((r) => r.answeredBy === by || r.answeredBy === "none");
      kept = oldRows.filter((r) => !rows.some((n) => n.id === r.id)); // an outage row stays: it is a result too
    } catch {
      name = `${model}-${new Date().toISOString().replace(/\D/g, "").slice(0, 14)}`;
      console.warn(`${file} is not valid JSON: writing this run to ${name}.json instead`);
    }
  }
  // a judged row of an earlier run is not replaced by the same case without a verdict (judge down, or --no-judge)
  const before = new Map(oldRows.map((r) => [r.id, r]));
  const all = [...kept, ...rows.map((n) => (!n.judge && before.get(n.id)?.judge ? before.get(n.id)! : n))];
  writeFileSync(join(out, `${name}.json`), JSON.stringify({ date: new Date().toISOString(), model, tag, promptHash: hash, rows: all }, null, 2));
  const md = [`# Eval results: model ${model}`, "", `Prompt hash ${hash}. ${all.filter((r) => r.pass).length}/${all.length} passed. n = 1 run per case unless noted.`, "", "| Case | Answered by | Result | Failed checks | Tokens | s |", "|---|---|---|---|---|---|",
    ...all.map((r) => `| ${r.id} | ${r.answeredBy} | ${r.pass ? "PASS" : "FAIL"} | ${failedChecks(r).join(", ") || "-"} | ${r.tokens} | ${(r.latencyMs / 1000).toFixed(1)} |`),
    "", ...all.filter((r) => !r.pass).map((r) => `- ${r.id}: ${r.failures.join("; ")}`)];
  writeFileSync(join(out, `${name}.md`), md.join("\n") + "\n");
  return all;
}

export function makeEnv(model: string): Env {
  const [provider] = makeProviders({ ...process.env, MODEL_CHAIN: model });
  const data = nodeStore(process.env.SERVING_PATH ?? join(import.meta.dirname, "../data/serving.sqlite"));
  return { model, deps: { providers: [provider!], tools: airportTools(), data }, waitMs: COOLDOWN_MS };
}

export const defaultOut = () => join(import.meta.dirname, "results", new Date().toLocaleDateString("sv"));

async function main() {
  const { values } = parseArgs({ options: { model: { type: "string", default: "mock" }, tag: { type: "string" }, case: { type: "string" }, repeat: { type: "string", default: "1" }, out: { type: "string" }, pause: { type: "string" }, "no-judge": { type: "boolean", default: false } } });
  const model = values.model!;
  const tag = values.case ? `case ${values.case}` : values.tag ?? (model === "mock" ? "smoke" : "core");
  const cases = values.case ? CASES.filter((c) => c.id === values.case) : casesByTag(tag); // --case <id>: one case, whatever its tag
  if (!cases.length) throw new Error(`no cases with ${values.case ? "id" : "tag"} "${values.case ?? tag}"`);
  const env = makeEnv(model);
  console.log(`model ${model} = ${env.deps.providers[0]!.name}:${env.deps.providers[0]!.model} | tag ${tag} (${cases.length} cases) | prompt hash ${promptHash()}\n`);
  const rows = await runCases(env, cases, parseRepeat(values.repeat), Number(values.pause ?? (model === "mock" ? 0 : 4)) * 1000);
  const judged = values["no-judge"] ? rows : await judgeWhereNeeded(model, rows);
  table(judged);
  writeResults(values.out ?? defaultOut(), model, tag, judged);
  process.exitCode = judged.every((r) => r.pass) ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
