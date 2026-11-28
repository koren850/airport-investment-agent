import { z } from "zod";
import { MAX_MODEL_CALLS, MAX_STEPS } from "../../limits.js";
import type { DataStore } from "../data/store.js";
import type { AgentEvent } from "../events.js";
import { LlmError, type LlmProvider, type Message, type ToolCall, type ToolSpec, type Usage } from "../llm/provider.js";
import { AuditLog } from "./audit.js";
import { shouldFallback } from "./fallback.js";
import { toSpec, ToolError, type ToolDef } from "./tools.js";

// The agent loop: user message -> model -> (tool calls -> results)* -> answer.
// If a model fails, the same turn restarts on the next model of the chain.

export interface AskDeps {
  providers: LlmProvider[]; // the chain, best first
  tools: ToolDef[];
  data: DataStore;
  system: string;
  audit?: AuditLog;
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
  usage: Usage; // all attempts together
  finish: string;
  stoppedBy?: "step_limit" | "data_mode";
  latencyMs: number;
}

const STEP_LIMIT_REPLY = "I could not finish this analysis within the step limit. Please narrow the question (fewer airports or one metric).";
const DATA_MODE_REPLY = "I could not produce a verified explanation; here is the data.";
const NO_MODEL_REPLY = "No model is available right now. Please try again in a minute.";

export async function ask(deps: AskDeps, input: AskInput, onEvent: (e: AgentEvent) => void = () => {}): Promise<AskResult> {
  const started = Date.now();
  const run: Run = { audit: deps.audit ?? new AuditLog(), modelCalls: 0, usage: { inputTokens: 0, outputTokens: 0 }, toolCalls: [], toolOutputs: [], onEvent };
  const tools = new Map(deps.tools.map((t) => [t.name, t]));
  const specs = deps.tools.map(toSpec);
  const attempts: string[] = [];

  for (const provider of deps.providers) {
    if (run.modelCalls >= MAX_MODEL_CALLS) break;
    attempts.push(provider.name);
    onEvent({ type: "attempt", provider: provider.name });
    // Every attempt starts clean: the system prompt, the earlier turns as plain text, the new question.
    const messages: Message[] = [{ role: "system", content: deps.system }, ...(input.history ?? []), { role: "user", content: input.message }];
    try {
      const r = await attempt(provider, messages, specs, tools, deps.data, run);
      return { ...r, provider: provider.name, attempts, toolCalls: run.toolCalls, usage: run.usage, latencyMs: Date.now() - started };
    } catch (err) {
      if (!shouldFallback(err)) throw err;
      onEvent({ type: "fallback", from: provider.name, reason: err.message });
    }
  }

  // Every model failed: show the data the tools already returned, never an unverified text.
  const reply = run.toolOutputs.length ? `${DATA_MODE_REPLY}\n${run.toolOutputs.join("\n")}` : NO_MODEL_REPLY;
  return { reply, provider: "none", attempts, steps: 0, toolCalls: run.toolCalls, usage: run.usage, finish: "data_mode", stoppedBy: "data_mode", latencyMs: Date.now() - started };
}

interface Run {
  audit: AuditLog;
  modelCalls: number;
  usage: Usage;
  toolCalls: AskResult["toolCalls"];
  toolOutputs: string[]; // successful tool results, kept for data mode
  onEvent: (e: AgentEvent) => void;
}

/** One model, up to MAX_STEPS calls. Throws LlmError when the model fails, so ask() can move on. */
async function attempt(provider: LlmProvider, messages: Message[], specs: ToolSpec[], tools: Map<string, ToolDef>, data: DataStore, run: Run) {
  for (let steps = 1; steps <= MAX_STEPS && run.modelCalls < MAX_MODEL_CALLS; steps++) {
    const t0 = Date.now();
    const turn = await provider.complete({ messages, tools: specs });
    run.modelCalls++;
    run.usage.inputTokens += turn.usage.inputTokens;
    run.usage.outputTokens += turn.usage.outputTokens;
    run.onEvent({ type: "step", provider: provider.name, finish: turn.finish, usage: turn.usage, ms: Date.now() - t0 });

    if (turn.finish === "length") throw new LlmError("truncated", "the answer hit the token cap");
    if (!turn.toolCalls.length) {
      const reply = turn.text.trim();
      if (!reply) throw new LlmError("empty", "no text and no tool call");
      return { reply, steps, finish: turn.finish };
    }
    if (steps === MAX_STEPS) break; // another tool round would need a step we do not have
    messages.push(turn.message); // unchanged: the provider may need fields we do not understand
    // Independent tool calls run in parallel; the results go back together.
    messages.push(...(await Promise.all(turn.toolCalls.map((c) => execute(c, tools, data, run)))));
  }
  return { reply: STEP_LIMIT_REPLY, steps: MAX_STEPS, finish: "step_limit", stoppedBy: "step_limit" as const };
}

async function execute(call: ToolCall, tools: Map<string, ToolDef>, data: DataStore, run: Run): Promise<Message> {
  const t0 = Date.now();
  const finish = (outcome: "ok" | "error", content: string, detail?: string): Message => {
    run.audit.add({ tool: call.name, input: call.input, outcome, detail, ms: Date.now() - t0 });
    run.toolCalls.push({ name: call.name, outcome });
    run.onEvent({ type: "tool", name: call.name, input: call.input, outcome, ms: Date.now() - t0 });
    if (outcome === "ok") run.toolOutputs.push(content);
    return { role: "tool", tool_call_id: call.id, content };
  };

  const tool = tools.get(call.name);
  if (!tool) return finish("error", `Unknown tool: ${call.name}`, "unknown tool");

  // The model's arguments are untrusted input: check them against the schema first.
  const parsed = tool.schema.safeParse(call.input);
  if (!parsed.success) return finish("error", `Invalid input: ${z.prettifyError(parsed.error)}`, "invalid input");

  try {
    return finish("ok", JSON.stringify(await tool.run(parsed.data, { data, audit: run.audit })));
  } catch (err) {
    const msg = err instanceof ToolError ? err.message : "internal error";
    return finish("error", `Error: ${msg}`, err instanceof Error ? err.message : String(err));
  }
}
