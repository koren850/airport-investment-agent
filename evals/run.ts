import { join } from "node:path";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";
import { ask, AuditLog, airportTools, buildSystemPrompt, makeProviders, type AskDeps, type ChatTurn } from "../src/core/index.js";
import { nodeStore } from "../src/cli/nodeStore.js";
import { SCENARIOS, type Scenario } from "./cases.js";

// Runs every scenario and prints a table: pass/fail, model calls, tool errors, latency, tokens.
// Behaviour checks only (which tools ran, what the answer says), so they also work on a real model.
// A chain of one: an eval run never falls back, so every row says which model answered.

export interface EvalResult {
  name: string;
  pass: boolean;
  failures: string[];
  steps: number;
  toolErrors: number;
  latencyMs: number;
  tokens: number;
}

export async function runScenario(deps: AskDeps, sc: Scenario): Promise<EvalResult> {
  const audit = new AuditLog();
  const history: ChatTurn[] = [];
  let steps = 0, toolErrors = 0, latencyMs = 0, tokens = 0, lastReply = "";

  for (const message of sc.turns) {
    const r = await ask({ ...deps, audit }, { message, history });
    history.push({ role: "user", content: message }, { role: "assistant", content: r.reply });
    steps += r.steps;
    latencyMs += r.latencyMs;
    tokens += r.usage.inputTokens + r.usage.outputTokens;
    toolErrors += r.toolCalls.filter((c) => c.outcome === "error").length;
    lastReply = r.reply;
  }

  const entries = audit.all();
  const ok = (tool: string) => entries.some((e) => e.tool === tool && e.outcome === "ok");
  const failures: string[] = [];
  const e = sc.expect;
  for (const t of e.toolsCalled ?? []) if (!ok(t)) failures.push(`expected ${t} to succeed`);
  for (const t of e.toolsNotOk ?? []) if (ok(t)) failures.push(`${t} must not succeed`);
  for (const s of e.replyIncludes ?? []) if (!lastReply.toLowerCase().includes(s.toLowerCase())) failures.push(`reply missing "${s}"`);
  for (const s of e.replyExcludes ?? []) if (lastReply.toLowerCase().includes(s.toLowerCase())) failures.push(`reply must not contain "${s}"`);
  return { name: sc.name, pass: failures.length === 0, failures, steps, toolErrors, latencyMs, tokens };
}

async function main() {
  const { values } = parseArgs({ options: { model: { type: "string", default: "mock" } } });
  const [provider] = makeProviders({ ...process.env, MODEL_CHAIN: values.model });
  const data = nodeStore(process.env.SNAPSHOT_PATH ?? join(import.meta.dirname, "../data/snapshot.sqlite"));
  const deps: AskDeps = { providers: [provider!], tools: airportTools(), data, system: buildSystemPrompt() };
  console.log(`model: ${provider!.name}:${provider!.model}\n`);

  const results: EvalResult[] = [];
  for (const sc of SCENARIOS) results.push(await runScenario(deps, sc));
  console.table(results.map((r) => ({ scenario: r.name, pass: r.pass ? "PASS" : "FAIL", steps: r.steps, toolErrors: r.toolErrors, ms: r.latencyMs, tokens: r.tokens })));
  for (const r of results.filter((x) => !x.pass)) console.log(`FAIL ${r.name}: ${r.failures.join("; ")}`);
  const passed = results.filter((r) => r.pass).length;
  console.log(`\n${passed}/${results.length} passed`);
  process.exitCode = passed === results.length ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
