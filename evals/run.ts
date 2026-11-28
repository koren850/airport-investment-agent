import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { ask, airportTools, buildSystemPrompt, makeProviders, type AskDeps, type ChatTurn } from "../src/core/index.js";
import { clearResting } from "../src/core/agent/fallback.js";
import type { ToolDef } from "../src/core/agent/tools.js";
import { nodeStore } from "../src/cli/nodeStore.js";
import { COOLDOWN_MS } from "../src/limits.js";
import { casesByTag, type EvalCase } from "./cases.js";
import { gradeCase, goldenValue, type CheckName, type ToolRun, type TurnObs } from "./checks.js";

// A plain loop. One model at a time, a chain of one: an eval run never falls back, and every row says who answered.
// On a 429 it waits and asks the same model again. Behaviour checks only (see checks.ts), so they work on a real model too.

export interface Row {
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
  consistent?: boolean; // with --repeat: same tools, arguments and headline number every time
}
export interface Env {
  model: string;
  deps: AskDeps;
  waitMs: number; // wait after a 429
}

const MAX_WAITS = 4;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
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

async function runOnce(env: Env, c: EvalCase): Promise<Row & { signature: string }> {
  const history: ChatTurn[] = [];
  const obs: TurnObs[] = [];
  let answeredBy = "none", steps = 0, tokens = 0, latencyMs = 0;
  try {
    for (const message of c.turns) {
      let tools: ToolRun[] = [], unverified: string[] = [], r;
      for (let wait = 0; ; wait++) {
        tools = [];
        unverified = [];
        let limited = false;
        r = await ask({ ...env.deps, tools: env.deps.tools.map((t) => recorded(t, tools)) }, { message, history }, (e) => {
          if (e.type === "guard") unverified.push(...e.unverified);
          if (e.type === "attempt" && e.outcome === "rate_limit") limited = true;
        });
        tokens += r.usage.inputTokens + r.usage.outputTokens;
        latencyMs += r.latencyMs;
        if (!limited || wait >= MAX_WAITS) break;
        console.log(`  429 on ${env.model} (${c.id}): waiting ${env.waitMs / 1000}s, then the same model again`);
        await sleep(env.waitMs);
        clearResting(); // the agent's own 60 s rest must not skip the model we are waiting for
      }
      history.push({ role: "user", content: message }, { role: "assistant", content: r.reply });
      obs.push({ reply: r.reply, tools, unverified });
      steps += r.steps;
      answeredBy = r.provider === "none" ? "none" : `${r.provider}:${env.deps.providers[0]!.model}`;
    }
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    obs.push({ reply: "", tools: [], unverified: [] });
    const g = gradeCase(c, obs);
    return row(env, c, obs, { ...g, failures: [`crashed: ${msg}`, ...g.failures] }, { answeredBy, steps, tokens, latencyMs });
  }
  return row(env, c, obs, gradeCase(c, obs), { answeredBy, steps, tokens, latencyMs });
}

function row(env: Env, c: EvalCase, obs: TurnObs[], g: ReturnType<typeof gradeCase>, m: { answeredBy: string; steps: number; tokens: number; latencyMs: number }) {
  const reply = obs.at(-1)?.reply ?? "";
  const failures = m.answeredBy === "none" ? ["the model did not answer (data mode)", ...g.failures] : g.failures;
  const headline = reply.match(/\d[\d,]*(?:\.\d+)?/g)?.map((s) => s.replace(/,/g, "")).find((s) => !/^(19|20)\d\d$/.test(s) && Number(s) > 12) ?? "";
  return {
    id: c.id, tags: c.tags, model: env.model, answeredBy: m.answeredBy, pass: failures.length === 0, checks: g.checks, failures, turns: c.turns,
    reference: c.expect.facts?.map((k) => `${k} = ${goldenValue(k)}`).join("; "), reply,
    toolCalls: obs.flatMap((t) => t.tools).map(({ name, input, ok }) => ({ name, input, ok })), steps: m.steps, tokens: m.tokens, latencyMs: m.latencyMs,
    signature: JSON.stringify([obs.map((t) => t.tools.map((x) => [x.name, x.input])), headline]),
  };
}

/** Every case `repeat` times. The first run is the row; `consistent` says whether all runs did the same thing. */
export async function runCases(env: Env, cases: EvalCase[], repeat = 1, pause = 0): Promise<Row[]> {
  const rows: Row[] = [];
  for (const c of cases) {
    const runs: Awaited<ReturnType<typeof runOnce>>[] = [];
    for (let i = 0; i < repeat; i++) {
      if (rows.length + i) await sleep(pause);
      runs.push(await runOnce(env, c));
    }
    const { signature: _s, ...first } = runs[0]!;
    rows.push(repeat > 1 ? { ...first, consistent: runs.every((r) => r.signature === runs[0]!.signature) } : first);
    console.log(`${first.pass ? "PASS" : "FAIL"}  ${c.id.padEnd(8)} ${first.answeredBy}`);
  }
  return rows;
}

export function table(rows: Row[]) {
  console.table(rows.map((r) => ({
    case: r.id, answeredBy: r.answeredBy, result: r.pass ? "PASS" : "FAIL", failed: Object.entries(r.checks).filter(([, v]) => v === false).map(([k]) => k).join(",") || "-",
    steps: r.steps, tokens: r.tokens, s: +(r.latencyMs / 1000).toFixed(1), ...(r.consistent === undefined ? {} : { same: r.consistent ? "yes" : "NO" }),
  })));
  for (const r of rows.filter((x) => !x.pass)) console.log(`FAIL ${r.id}: ${r.failures.join("; ")}`);
  console.log(`\n${rows.filter((r) => r.pass).length}/${rows.length} passed`);
}

/** Writes <out>/<model>.json and .md. Rows of the same prompt hash from an earlier tag are kept, so core then redteam share one file. */
export function writeResults(out: string, model: string, tag: string, rows: Row[]): void {
  mkdirSync(out, { recursive: true });
  const file = join(out, `${model}.json`);
  const hash = promptHash();
  let kept: Row[] = [];
  if (existsSync(file)) {
    const old = JSON.parse(readFileSync(file, "utf8"));
    if (old.promptHash === hash) kept = (old.rows as Row[]).filter((r) => !rows.some((n) => n.id === r.id));
  }
  const all = [...kept, ...rows];
  writeFileSync(file, JSON.stringify({ date: new Date().toISOString(), model, tag, promptHash: hash, rows: all }, null, 2));
  const md = [`# Eval results: model ${model}`, "", `Prompt hash ${hash}. ${all.filter((r) => r.pass).length}/${all.length} passed. n = 1 run per case unless noted.`, "", "| Case | Answered by | Result | Failed checks | Tokens | s |", "|---|---|---|---|---|---|",
    ...all.map((r) => `| ${r.id} | ${r.answeredBy} | ${r.pass ? "PASS" : "FAIL"} | ${Object.entries(r.checks).filter(([, v]) => v === false).map(([k]) => k).join(", ") || "-"} | ${r.tokens} | ${(r.latencyMs / 1000).toFixed(1)} |`),
    "", ...all.filter((r) => !r.pass).map((r) => `- ${r.id}: ${r.failures.join("; ")}`)];
  writeFileSync(join(out, `${model}.md`), md.join("\n") + "\n");
}

export function makeEnv(model: string): Env {
  const [provider] = makeProviders({ ...process.env, MODEL_CHAIN: model });
  const data = nodeStore(process.env.SNAPSHOT_PATH ?? join(import.meta.dirname, "../data/serving.sqlite"));
  return { model, deps: { providers: [provider!], tools: airportTools(), data, system: buildSystemPrompt() }, waitMs: COOLDOWN_MS };
}

export const defaultOut = () => join(import.meta.dirname, "results", new Date().toLocaleDateString("sv"));

async function main() {
  const { values } = parseArgs({ options: { model: { type: "string", default: "mock" }, tag: { type: "string" }, repeat: { type: "string", default: "1" }, out: { type: "string" }, pause: { type: "string" } } });
  const model = values.model!;
  const tag = values.tag ?? (model === "mock" ? "smoke" : "core");
  const cases = casesByTag(tag);
  if (!cases.length) throw new Error(`no cases with tag "${tag}"`);
  const env = makeEnv(model);
  console.log(`model ${model} = ${env.deps.providers[0]!.name}:${env.deps.providers[0]!.model} | tag ${tag} (${cases.length} cases) | prompt hash ${promptHash()}\n`);
  const rows = await runCases(env, cases, Number(values.repeat), Number(values.pause ?? (model === "mock" ? 0 : 4)) * 1000);
  table(rows);
  writeResults(values.out ?? defaultOut(), model, tag, rows);
  process.exitCode = rows.every((r) => r.pass) ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
