import { z } from "zod";
import { buildSystemPrompt } from "../../../prompts/system.js";
import { COOLDOWN_MS, GUARD_MODE, MAX_MODEL_CALLS, MAX_STEPS, MAX_TOOL_CALLS_PER_TURN, REQUEST_TIMEOUT_MS, SOON_MS } from "../../limits.js";
import type { DataStore } from "../data/store.js";
import type { AgentEvent } from "../events.js";
import { LlmError, type LlmProvider, type Message, type ToolCall, type ToolSpec, type Usage } from "../llm/provider.js";
import { AuditLog } from "./audit.js";
import { detectLang, fixedReply, type Lang } from "../lang.js";
import { dataSummary } from "./dataSummary.js";
import { isResting, rest, restEnds, shouldFallback, soonest } from "./fallback.js";
import { checkAnswer, collectNumbers, dataOnly } from "./numberGuard.js";
import { toSpec, ToolError, type ToolDef } from "./tools.js";

// The agent loop: user message -> model -> (tool calls -> results)* -> answer.
// If a model fails, the same turn restarts on the next model of the chain.

export interface AskDeps {
  providers: LlmProvider[]; // the chain, best first
  tools: ToolDef[];
  data: DataStore;
  system?: string; // default: the 8 rules in prompts/system.ts
  audit?: AuditLog;
  // The next three exist for tests; production uses the defaults.
  now?: () => number; // clock for the cooldown and the request deadline
  timeoutMs?: number; // the whole question (default REQUEST_TIMEOUT_MS)
  guardMode?: "warn" | "block"; // default GUARD_MODE
}

export interface ToolResult {
  name: string;
  input: unknown;
  result: Record<string, unknown>;
}

export type ChatTurn = { role: "user" | "assistant"; content: string };

export interface AskInput {
  message: string;
  history?: ChatTurn[];
}

export interface AskResult {
  reply: string;
  provider: string; // the model that answered ("none" in data mode)
  attempts: string[]; // every model tried, in order
  steps: number; // model calls in the answering attempt
  toolCalls: { name: string; outcome: "ok" | "error" }[];
  toolResults: ToolResult[]; // every successful tool result in full (with `full`), for the table and the sources
  usage: Usage; // all attempts together
  finish: string;
  stoppedBy?: "data_mode"; // set when no model produced a verified answer
  latencyMs: number;
}

export async function ask(deps: AskDeps, input: AskInput, onEvent: (e: AgentEvent) => void = () => {}): Promise<AskResult> {
  const now = deps.now ?? Date.now;
  const started = now();
  const lang = detectLang(input.message);
  const run: Run = {
    tools: new Map(deps.tools.map((t) => [t.name, t])),
    data: deps.data,
    audit: deps.audit ?? new AuditLog(),
    modelCalls: 0,
    usage: { inputTokens: 0, outputTokens: 0 },
    toolCalls: [],
    toolResults: [],
    known: [input.message], // numbers the user typed are allowed in the answer
    deadline: started + (deps.timeoutMs ?? REQUEST_TIMEOUT_MS),
    guardMode: deps.guardMode ?? GUARD_MODE,
    lang,
    now,
    onEvent,
  };
  const specs = deps.tools.map(toSpec);
  const system = deps.system ?? buildSystemPrompt();
  const attempts: string[] = [];

  // When every model is resting, the one whose rest ends first is worth a try, but only if that is within a few seconds.
  const allResting = deps.providers.length > 0 && deps.providers.every((p) => isResting(p.name, now()));
  const next = allResting ? soonest(deps.providers) : undefined;
  const chain = allResting ? (next && restEnds(next.name) - now() <= SOON_MS ? [next] : []) : deps.providers;
  if (allResting && !chain.length) for (const p of deps.providers) onEvent({ type: "skip", provider: p.name });
  const failures = new Set<string>(); // why models failed, to pick the honest reply when no data was fetched

  for (const provider of chain) {
    if (run.modelCalls >= MAX_MODEL_CALLS || now() >= run.deadline) break;
    if (!allResting && isResting(provider.name, now())) {
      onEvent({ type: "skip", provider: provider.name });
      continue;
    }
    attempts.push(provider.name);
    const t0 = now();
    const tokens0 = run.usage.inputTokens + run.usage.outputTokens;
    const report = (outcome: string, detail?: string) =>
      onEvent({ type: "attempt", provider: provider.name, outcome, detail, ms: now() - t0, tokens: run.usage.inputTokens + run.usage.outputTokens - tokens0 });
    // Every attempt starts clean: the system prompt, the earlier turns as plain text, the new question.
    const messages: Message[] = [{ role: "system", content: system }, ...(input.history ?? []), { role: "user", content: input.message }];
    try {
      const r = await attempt(provider, messages, specs, run);
      report("ok");
      return { ...r, provider: provider.name, attempts, toolCalls: run.toolCalls, toolResults: run.toolResults, usage: run.usage, latencyMs: now() - started };
    } catch (err) {
      if (!shouldFallback(err)) throw err;
      failures.add(err.kind);
      if (err.kind === "rate_limit") rest(provider.name, now(), COOLDOWN_MS);
      report(err.kind, err.message);
    }
  }

  // Every model failed: show the data the tools already returned, never an unverified text.
  // With no data to show, say what really happened: numbers I could not verify, a loop I had to stop, or no model at all.
  const noData = failures.has("unverified") ? "unverified" : failures.has("step_limit") ? "stepLimit" : "noModel";
  const reply = run.toolResults.length ? `${fixedReply("dataMode", lang)}\n${dataSummary(run.toolResults)}` : fixedReply(noData, lang);
  return { reply, provider: "none", attempts, steps: 0, toolCalls: run.toolCalls, toolResults: run.toolResults, usage: run.usage, finish: "data_mode", stoppedBy: "data_mode", latencyMs: now() - started };
}

interface Run {
  tools: Map<string, ToolDef>;
  data: DataStore;
  audit: AuditLog;
  modelCalls: number;
  usage: Usage;
  toolCalls: AskResult["toolCalls"];
  toolResults: ToolResult[]; // the same results with `full` kept: the UI draws from these, the model never sees `full`
  known: string[]; // every value whose numbers the answer may use: the question, tool arguments, tool results
  deadline: number; // the whole question must be done by then
  guardMode: "warn" | "block";
  lang: Lang;
  now: () => number;
  onEvent: (e: AgentEvent) => void;
}

/** One model, up to MAX_STEPS calls. Throws LlmError when the model fails, so ask() can move on. */
async function attempt(provider: LlmProvider, messages: Message[], specs: ToolSpec[], run: Run) {
  let badTurns = 0; // model turns in this attempt with at least one invalid tool call
  for (let steps = 1; steps <= MAX_STEPS && run.modelCalls < MAX_MODEL_CALLS; steps++) {
    const t0 = Date.now();
    run.modelCalls++; // counted before the call: a failed call also uses quota
    const turn = await withDeadline(provider.complete({ messages, tools: specs }), run.deadline - run.now());
    run.usage.inputTokens += turn.usage.inputTokens;
    run.usage.outputTokens += turn.usage.outputTokens;
    run.onEvent({ type: "step", provider: provider.name, finish: turn.finish, usage: turn.usage, ms: Date.now() - t0 });

    if (turn.finish === "length") throw new LlmError("truncated", "the answer hit the token cap");
    if (!turn.toolCalls.length) {
      const reply = turn.text.trim();
      if (!reply) throw new LlmError("empty", "the model sent no text");
      guard(reply, provider.name, run);
      return { reply, steps, finish: turn.finish };
    }
    if (steps === MAX_STEPS) break; // another tool round would need a step we do not have
    messages.push(turn.message); // unchanged: the provider may need fields we do not understand
    // Independent tool calls run in parallel; the results go back together. Calls beyond the cap get an error result.
    const invalid = { seen: false }; // set by execute() when a call of this turn had invalid arguments
    messages.push(...(await Promise.all(turn.toolCalls.map((c, i) => execute(c, run, i < MAX_TOOL_CALLS_PER_TURN, invalid)))));
    if (invalid.seen && ++badTurns >= 2) throw new LlmError("client", "the model sent invalid tool arguments twice");
  }
  // Out of steps or calls: this model fails like any other, so the next one can try and the last resort is data mode.
  throw new LlmError("step_limit", `no answer after ${run.modelCalls} model calls`);
}

/** The number guard. "warn": report the numbers and go on. "block": the model fails, ask() moves to the next one. */
function guard(reply: string, provider: string, run: Run): void {
  const { ok, unverified } = checkAnswer(reply, collectNumbers(run.known));
  if (ok) return;
  const blocked = run.guardMode === "block";
  run.onEvent({ type: "guard", provider, unverified, blocked });
  if (blocked) throw new LlmError("unverified", `numbers not in the tool results: ${unverified.join(", ")}`);
}

/** A model call that is still running when the question's time is up counts as a timeout. */
function withDeadline<T>(call: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new LlmError("timeout", "the question ran out of time")), Math.max(ms, 1))));
  return Promise.race([call, late]).finally(() => clearTimeout(timer));
}

async function execute(call: ToolCall, run: Run, allowed: boolean, invalid: { seen: boolean }): Promise<Message> {
  const t0 = Date.now();
  const result = (outcome: "ok" | "error", content: string, detail?: string): Message => {
    run.audit.add({ tool: call.name, input: call.input, outcome, detail, ms: Date.now() - t0 });
    run.toolCalls.push({ name: call.name, outcome });
    run.onEvent({ type: "tool", name: call.name, input: call.input, outcome, ms: Date.now() - t0 });
    return { role: "tool", tool_call_id: call.id, content };
  };

  if (!allowed) return result("error", `Error: too many tool calls in one turn (max ${MAX_TOOL_CALLS_PER_TURN}). Ask for fewer airports at once.`, "too many tool calls");

  const tool = run.tools.get(call.name);
  if (!tool) return result("error", `Unknown tool: ${call.name}`, "unknown tool");

  // The model's arguments are untrusted input: check them against the schema first.
  const parsed = tool.schema.safeParse(call.input);
  if (!parsed.success) {
    invalid.seen = true;
    return result("error", `Invalid input: ${z.prettifyError(parsed.error)}`, "invalid input");
  }

  try {
    // A tool may return a long `full` copy next to the short one; the model only gets the short one.
    const out = (await tool.run(parsed.data, { data: run.data, audit: run.audit })) as Record<string, unknown>;
    const { full: _full, ...forModel } = out;
    run.toolResults.push({ name: call.name, input: call.input, result: out });
    run.known.push(...dataOnly(forModel), ...dataOnly(call.input)); // data values only; the tool's own arguments (a threshold, a year) are not inventions
    return result("ok", JSON.stringify(forModel));
  } catch (err) {
    const msg = err instanceof ToolError ? err.message : "internal error";
    return result("error", `Error: ${msg}`, err instanceof Error ? err.message : String(err));
  }
}
