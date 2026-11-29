// npm run drill: checks that the model chain falls back as designed, by injecting faults into calls on the live chain.
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ask, airportTools, makeProviders, type AskDeps } from "../src/core/index.js";
import { clearResting } from "../src/core/agent/fallback.js";
import type { AgentEvent } from "../src/core/events.js";
import { LIVE_CHAIN } from "../src/core/llm/makeProviders.js";
import type { LlmProvider } from "../src/core/llm/provider.js";
import { isEntryScript } from "../src/cli/entry.js";
import { withFault } from "../src/cli/fault.js";
import { nodeStore } from "../src/cli/nodeStore.js";
import { CASES } from "./cases.js";

// The fallback drill: one short question asked three times on the live chain (a, c), each time with a fault injected (src/cli/fault.ts).
//   429-first:  the first model answers 429 on every call -> the second model answers.
//   all-fail:   every model answers 429                   -> no model text: the code-written data-mode reply.
//   500-once:   the first model's first call is a 500     -> the same model is asked once more and answers.
// What is written down is what ask() reported (its events), not what the drill hoped for. `npm run drill` writes <out>/drill.json;
// publish.ts puts `passed` and `note` on the "How it was tested" page.

/** One scenario as it ran. `passed` compares the attempts ask() reported with the designed behaviour (`expect` is that behaviour in words). */
export interface DrillScenario {
  id: "429-first" | "all-fail" | "500-once";
  faults: string[]; // FAULT values, applied in order
  expect: string;
  passed: boolean;
  answeredBy: string; // provider:model, or "none"
  finish: string;
  attempts: { model: string; outcome: string; detail?: string }[]; // one per model tried, in order
  retries: { model: string; after: string }[];
  guardBlocks: number;
  tokens: number;
  latencyMs: number;
  reply: string; // the first 600 characters
}
/** The whole of drill.json. */
export interface Drill {
  date: string;
  chain: string[]; // provider:model, best first
  question: string;
  passed: boolean;
  note: string; // one line for the page
  scenarios: DrillScenario[];
}

/** "provider:model", the form the faults and the results use. */
const idOf = (p: LlmProvider) => `${p.name}:${p.model}`;

/** Runs the three scenarios on `deps.providers` (two models at least). Every scenario starts with no model resting. */
export async function runDrill(deps: AskDeps, question: string, now = new Date()): Promise<Drill> {
  const [first, second] = deps.providers;
  if (!first || !second) throw new Error("the drill needs a chain of two models");
  const plan: Pick<DrillScenario, "id" | "faults" | "expect">[] = [
    { id: "429-first", faults: [`${idOf(first)}:429`], expect: `${first.model} fails with a rate limit, ${second.model} answers` },
    { id: "all-fail", faults: deps.providers.map((p) => `${idOf(p)}:429`), expect: "no model answers: the data-mode reply, 0 tokens" },
    { id: "500-once", faults: [`${idOf(first)}:500x1`], expect: `${first.model} is asked once more after the 500 and answers` },
  ];
  const scenarios: DrillScenario[] = [];
  for (const s of plan) {
    clearResting(); // a 429 of the scenario before must not make this one skip a model
    const events: AgentEvent[] = [];
    const providers = s.faults.reduce(withFault, deps.providers);
    const r = await ask({ ...deps, providers }, { message: question }, (e) => events.push(e));
    const attempts = events.flatMap((e) =>
      e.type === "attempt" ? [{ model: e.model, outcome: e.outcome, ...(e.detail ? { detail: e.detail } : {}) }] : [],
    );
    const retries = events.flatMap((e) => (e.type === "retry" ? [{ model: e.model, after: e.after }] : []));
    const answeredBy = r.provider === "none" ? "none" : r.attempts.at(-1)!;
    const outcomes = attempts.map((a) => `${a.model}:${a.outcome}`).join(",");
    const passed = {
      "429-first": outcomes === `${first.model}:rate_limit,${second.model}:ok` && answeredBy === idOf(second),
      "all-fail":
        r.finish === "data_mode" && attempts.every((a) => a.outcome === "rate_limit") && attempts.length === deps.providers.length,
      "500-once": outcomes === `${first.model}:ok` && retries.some((x) => x.after === "server") && answeredBy === idOf(first),
    }[s.id];
    scenarios.push({
      ...s,
      passed,
      answeredBy,
      finish: r.finish,
      attempts,
      retries,
      guardBlocks: events.filter((e) => e.type === "guard" && e.blocked).length,
      tokens: r.usage.inputTokens + r.usage.outputTokens,
      latencyMs: r.latencyMs,
      reply: r.reply.slice(0, 600),
    });
  }
  clearResting();
  const ok = scenarios.filter((s) => s.passed).length;
  const said = (s: DrillScenario) => (s.answeredBy === "none" ? "the data-mode reply" : `${s.answeredBy.split(":")[1]} answered`);
  const [limited, allFail, flaky] = scenarios as [DrillScenario, DrillScenario, DrillScenario];
  const note =
    `${ok} of ${scenarios.length} scenarios behaved as designed (${now.toISOString().slice(0, 10)}, faults injected on the command line, real models). ` +
    `A 429 on ${first.model}: ${said(limited)}. A 429 on every model: ${said(allFail)}, ${allFail.tokens} tokens. ` +
    `One 500 on ${first.model}: ${flaky.retries.length ? "asked once more, " : ""}${said(flaky)}.`;
  return { date: now.toISOString(), chain: deps.providers.map(idOf), question, passed: ok === scenarios.length, note, scenarios };
}

/**
 * The command line: --out (default evals/results/final) and --case, the case whose first turn is the question (default cmp-A3).
 * Writes drill.json. The exit code is 1 when a scenario did not behave as designed.
 */
async function main() {
  const { values } = parseArgs({
    options: { out: { type: "string", default: join(import.meta.dirname, "results/final") }, case: { type: "string", default: "cmp-A3" } },
  });
  const question = CASES.find((c) => c.id === values.case)?.turns[0];
  if (!question) throw new Error(`no case "${values.case}"`);
  const data = nodeStore(process.env.SERVING_PATH ?? join(import.meta.dirname, "../data/serving.sqlite"));
  const providers = makeProviders({ ...process.env, MODEL_CHAIN: LIVE_CHAIN });
  const drill = await runDrill({ providers, tools: airportTools(), data }, question);
  for (const s of drill.scenarios)
    console.log(
      `${s.passed ? "PASS" : "FAIL"}  ${s.id.padEnd(9)} answered by ${s.answeredBy} | ${s.attempts.map((a) => `${a.model}: ${a.outcome}`).join(", ")}` +
        (s.retries.length ? ` | retried after ${s.retries.map((x) => x.after).join(", ")}` : ""),
    );
  mkdirSync(values.out!, { recursive: true });
  writeFileSync(join(values.out!, "drill.json"), JSON.stringify(drill, null, 2) + "\n");
  console.log(`\n${drill.note}\nwritten to ${join(values.out!, "drill.json")}`);
  process.exitCode = drill.passed ? 0 : 1;
}

if (isEntryScript(import.meta.url)) await main();
