import { z } from "zod";
import { buildSystemPrompt } from "../../../prompts/system.js";
import { COOLDOWN_MS, GUARD_MODE, MAX_MODEL_CALLS, MAX_STEPS, REQUEST_TIMEOUT_MS } from "../../limits.js";
import type { DataStore } from "../data/store.js";
import type { AgentEvent } from "../events.js";
import { LlmError, type LlmProvider, type Message, type ToolCall, type ToolSpec, type Usage } from "../llm/provider.js";
import { AuditLog } from "./audit.js";
import { detectLang, fixedReply, type Lang } from "../lang.js";
import { isResting, rest, shouldFallback } from "./fallback.js";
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
  stoppedBy?: "step_limit" | "data_mode";
  latencyMs: number;
}

export async function ask(deps: AskDeps, input: AskInput, onEvent: (e: AgentEvent) => void = () => {}): Promise<AskResult> {
  const now = deps.now ?? Date.now;
  const started = now();
  const lang = detectLang(input.message);
  const run: Run = {
    audit: deps.audit ?? new AuditLog(),
    modelCalls: 0,
    usage: { inputTokens: 0, outputTokens: 0 },
    toolCalls: [],
    toolResults: [],
    toolOutputs: [],
    known: [input.message], // numbers the user typed are allowed in the answer
    deadline: started + (deps.timeoutMs ?? REQUEST_TIMEOUT_MS),
    guardMode: deps.guardMode ?? GUARD_MODE,
    lang,
    now,
    onEvent,
  };
  const tools = new Map(deps.tools.map((t) => [t.name, t]));
  const specs = deps.tools.map(toSpec);
  const system = deps.system ?? buildSystemPrompt();
  const attempts: string[] = [];

  for (const provider of deps.providers) {
    if (run.modelCalls >= MAX_MODEL_CALLS || now() >= run.deadline) break;
    if (isResting(provider.name, now())) {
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
      const r = await attempt(provider, messages, specs, tools, deps.data, run);
      report("ok");
      return { ...r, provider: provider.name, attempts, toolCalls: run.toolCalls, toolResults: run.toolResults, usage: run.usage, latencyMs: now() - started };
    } catch (err) {
      if (!shouldFallback(err)) throw err;
      if (err.kind === "rate_limit") rest(provider.name, now(), COOLDOWN_MS);
      report(err.kind, err.message);
    }
  }

  // Every model failed: show the data the tools already returned, never an unverified text.
  const reply = run.toolOutputs.length ? `${fixedReply("dataMode", lang)}\n${run.toolOutputs.join("\n")}` : fixedReply("noModel", lang);
  return { reply, provider: "none", attempts, steps: 0, toolCalls: run.toolCalls, toolResults: run.toolResults, usage: run.usage, finish: "data_mode", stoppedBy: "data_mode", latencyMs: now() - started };
}

interface Run {
  audit: AuditLog;
  modelCalls: number;
  usage: Usage;
  toolCalls: AskResult["toolCalls"];
  toolResults: ToolResult[]; // the same results with `full` kept: the UI draws from these, the model never sees `full`
  toolOutputs: string[]; // successful tool results, kept for data mode
  known: string[]; // every text whose numbers the answer may use: the question, tool inputs, tool results
  deadline: number; // the whole question must be done by then
  guardMode: "warn" | "block";
  lang: Lang;
  now: () => number;
  onEvent: (e: AgentEvent) => void;
}

/** One model, up to MAX_STEPS calls. Throws LlmError when the model fails, so ask() can move on. */
async function attempt(provider: LlmProvider, messages: Message[], specs: ToolSpec[], tools: Map<string, ToolDef>, data: DataStore, run: Run) {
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
    // Independent tool calls run in parallel; the results go back together.
    messages.push(...(await Promise.all(turn.toolCalls.map((c) => execute(c, tools, data, run)))));
  }
  return { reply: fixedReply("stepLimit", run.lang), steps: MAX_STEPS, finish: "step_limit", stoppedBy: "step_limit" as const };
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

async function execute(call: ToolCall, tools: Map<string, ToolDef>, data: DataStore, run: Run): Promise<Message> {
  const t0 = Date.now();
  const finish = (outcome: "ok" | "error", content: string, detail?: string): Message => {
    run.audit.add({ tool: call.name, input: call.input, outcome, detail, ms: Date.now() - t0 });
    run.toolCalls.push({ name: call.name, outcome });
    run.onEvent({ type: "tool", name: call.name, input: call.input, outcome, ms: Date.now() - t0 });
    if (outcome === "ok") {
      if (!run.toolOutputs.includes(content)) run.toolOutputs.push(content); // two attempts may fetch the same data
      run.known.push(dataOnly(JSON.parse(content)), JSON.stringify(call.input)); // data fields only, no prose; the tool's own arguments (a threshold, a year) are not inventions
    }
    return { role: "tool", tool_call_id: call.id, content };
  };

  const tool = tools.get(call.name);
  if (!tool) return finish("error", `Unknown tool: ${call.name}`, "unknown tool");

  // The model's arguments are untrusted input: check them against the schema first.
  const parsed = tool.schema.safeParse(call.input);
  if (!parsed.success) return finish("error", `Invalid input: ${z.prettifyError(parsed.error)}`, "invalid input");

  try {
    // A tool may return a long `full` copy next to the short one; the model only gets the short one.
    const out = (await tool.run(parsed.data, { data, audit: run.audit })) as Record<string, unknown>;
    const { full: _full, ...forModel } = out;
    run.toolResults.push({ name: call.name, input: call.input, result: out });
    return finish("ok", JSON.stringify(forModel));
  } catch (err) {
    const msg = err instanceof ToolError ? err.message : "internal error";
    return finish("error", `Error: ${msg}`, err instanceof Error ? err.message : String(err));
  }
}
