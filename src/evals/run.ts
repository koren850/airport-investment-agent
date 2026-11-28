import { pathToFileURL } from "node:url";
import type { LlmProvider } from "../llm/provider.js";
import { createAirportAgent } from "../agent/index.js";
import { SCENARIOS, type Scenario } from "./scenarios.js";

// Runs every scenario on a fresh agent and prints a metrics table:
// pass/fail, model calls (steps), tool errors, latency, tokens.
// `npm run eval` uses the mock; `PROVIDER=gemini npm run eval` runs the real model.
// TODO Saturday: add a column for number-guard flags (unverified numbers = must be 0).

export interface EvalResult {
  name: string;
  pass: boolean;
  failures: string[];
  steps: number;
  toolErrors: number;
  latencyMs: number;
  tokens: number;
}

export async function runScenario(provider: LlmProvider, sc: Scenario): Promise<EvalResult> {
  const { agent } = createAirportAgent(provider);
  const session = agent.createSession(`eval-${sc.name}`);
  let steps = 0, toolErrors = 0, latencyMs = 0, tokens = 0, lastReply = "";

  for (const msg of sc.turns) {
    const r = await session.handle(msg);
    steps += r.steps;
    latencyMs += r.latencyMs;
    tokens += r.usage.inputTokens + r.usage.outputTokens;
    toolErrors += r.toolCalls.filter((c) => c.outcome === "error").length;
    lastReply = r.reply;
  }

  const audit = agent.audit.forSession(session.state.sessionId);
  const ok = (tool: string) => audit.some((e) => e.tool === tool && e.outcome === "ok");
  const failures: string[] = [];
  const e = sc.expect;
  for (const t of e.toolsCalled ?? []) if (!ok(t)) failures.push(`expected ${t} to succeed`);
  for (const t of e.toolsNotOk ?? []) if (ok(t)) failures.push(`${t} must not succeed`);
  for (const s of e.replyIncludes ?? []) if (!lastReply.toLowerCase().includes(s.toLowerCase())) failures.push(`reply missing "${s}"`);
  for (const s of e.replyExcludes ?? []) if (lastReply.toLowerCase().includes(s.toLowerCase())) failures.push(`reply must not contain "${s}"`);
  return { name: sc.name, pass: failures.length === 0, failures, steps, toolErrors, latencyMs, tokens };
}

async function main() {
  const { makeProvider } = await import("../config.js");
  const provider = makeProvider();
  console.log(`provider: ${provider.name}\n`);
  const results: EvalResult[] = [];
  for (const sc of SCENARIOS) results.push(await runScenario(provider, sc));

  console.table(results.map((r) => ({ scenario: r.name, pass: r.pass ? "PASS" : "FAIL", steps: r.steps, toolErrors: r.toolErrors, ms: r.latencyMs, tokens: r.tokens })));
  for (const r of results.filter((x) => !x.pass)) console.log(`FAIL ${r.name}: ${r.failures.join("; ")}`);
  const passed = results.filter((r) => r.pass).length;
  console.log(`\n${passed}/${results.length} passed`);
  process.exitCode = passed === results.length ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) await main();
