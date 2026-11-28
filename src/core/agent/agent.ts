import { z } from "zod";
import { buildSystemPrompt } from "../../../prompts/system.js";
import { COOLDOWN_MS, LOOKUP_GRACE_MS, MAX_MODEL_CALLS, MAX_STEPS, MAX_TOOL_CALLS_PER_TURN, REQUEST_TIMEOUT_MS } from "../../limits.js";
import type { DataStore } from "../data/store.js";
import type { AgentEvent } from "../events.js";
import { LlmError, type LlmProvider, type Message, type ModelTurn, type ToolCall, type ToolSpec, type Usage } from "../llm/provider.js";
import { groupDigits } from "../format.js";
import { detectLang, fixedReply, noModelReply, type Lang } from "../lang.js";
import { errorMessage } from "../errorMessage.js";
import { dataSummary } from "./dataSummary.js";
import { isResting, rest, shouldFallback } from "./fallback.js";
import { checkAnswer, collectNumbers, collectUrls, dataOnly } from "./numberGuard.js";
import { toSpec, ToolError, type ToolDef } from "./tools.js";

// The agent loop: user message -> model -> (tool calls -> results)* -> answer.
// A 5xx gets one retry on the same model; any other failure (a timeout too: the time is better spent on the next model), or a second 5xx, restarts the turn on the next model of the chain.

export interface AskDeps {
  providers: LlmProvider[]; // the chain, best first
  tools: ToolDef[];
  data: DataStore;
  // The next two exist for tests; production uses the defaults.
  now?: () => number; // clock for the cooldown and the request deadline
  timeoutMs?: number; // the whole question (default REQUEST_TIMEOUT_MS)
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
  toolCalls: { name: string; outcome: "ok" | "error" }[]; // every call of every attempt, not only the answering one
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
    modelCalls: 0,
    usage: { inputTokens: 0, outputTokens: 0 },
    toolCalls: [],
    allToolResults: [],
    deadline: started + (deps.timeoutMs ?? REQUEST_TIMEOUT_MS),
    lang,
    now,
    onEvent,
  };
  const specs = deps.tools.map(toSpec);
  const system = buildSystemPrompt();
  const attempts: string[] = [];

  const failures = new Set<string>(); // why models failed, to pick the honest reply when no data was fetched
  const tried: string[] = []; // one plain line per model that did not answer ("gemini-3.8-flash: rate limit"), for the no-model reply

  // A model resting after a 429 is skipped; when all of them rest, the loop skips them all and the fixed reply follows.
  for (const provider of deps.providers) {
    // A new model needs at least two calls (look up, then answer): with one left it would get no tools and could only answer without data.
    if (run.modelCalls >= MAX_MODEL_CALLS - 1 || now() >= run.deadline) break;
    const id = `${provider.name}:${provider.model}`; // rests and traces are per model: a and c are both "gemini" but never share a cooldown
    if (isResting(id, now())) {
      onEvent({ type: "skip", provider: provider.name, model: provider.model });
      tried.push(`${provider.model}: resting after a rate limit`);
      continue;
    }
    attempts.push(id);
    const t0 = now();
    const tokens0 = run.usage.inputTokens + run.usage.outputTokens;
    const report = (outcome: string, detail?: string) =>
      onEvent({
        type: "attempt",
        provider: provider.name,
        model: provider.model,
        outcome,
        detail,
        ms: now() - t0,
        tokens: run.usage.inputTokens + run.usage.outputTokens - tokens0,
      });
    // Every attempt starts clean: the system prompt, the earlier turns as plain text, the new question, and its own evidence.
    const evidence: Evidence = { known: [input.message], urls: collectUrls(input.message), toolResults: [] }; // numbers and links the user typed are allowed in the answer
    const messages: Message[] = [{ role: "system", content: system }, ...(input.history ?? []), { role: "user", content: input.message }];
    try {
      const r = await attempt(provider, messages, specs, run, evidence);
      report("ok");
      return {
        ...r,
        provider: provider.name,
        attempts,
        toolCalls: run.toolCalls,
        toolResults: evidence.toolResults,
        usage: run.usage,
        latencyMs: now() - started,
      };
    } catch (err) {
      if (!shouldFallback(err)) {
        report("crash", errorMessage(err));
        throw err;
      } // a bug in our code: the trace still shows it
      failures.add(err.kind);
      tried.push(`${provider.model}: ${err.kind.replaceAll("_", " ")}`);
      if (err.kind === "rate_limit") rest(id, now(), COOLDOWN_MS);
      report(err.kind, err.message);
    }
  }

  // Every model failed: show the data the tools already returned, never an unverified text.
  // With no data to show, say what really happened: numbers I could not verify, a loop I had to stop, or no model at all.
  let reply: string;
  if (run.allToolResults.length) reply = `${fixedReply("dataMode", lang)}\n${dataSummary(run.allToolResults)}`;
  else if (failures.has("unverified")) reply = fixedReply("unverified", lang);
  else if (failures.has("step_limit")) reply = fixedReply("stepLimit", lang);
  else {
    reply = noModelReply(lang, tried);
    const more = await lookupNamedAirports(input.message, run);
    if (run.allToolResults.length) reply += `\n${fixedReply("noModelData", lang)}\n${dataSummary(run.allToolResults)}`;
    if (more) reply += `\n${fixedReply("noModelMore", lang)}`;
  }
  return {
    reply,
    provider: "none",
    attempts,
    steps: 0,
    toolCalls: run.toolCalls,
    toolResults: run.allToolResults,
    usage: run.usage,
    finish: "data_mode",
    stoppedBy: "data_mode",
    latencyMs: now() - started,
  };
}

interface Run {
  tools: Map<string, ToolDef>;
  data: DataStore;
  modelCalls: number;
  usage: Usage;
  toolCalls: AskResult["toolCalls"];
  allToolResults: ToolResult[]; // every attempt's results: data mode shows these when no model answers
  deadline: number; // the whole question must be done by then
  lang: Lang;
  now: () => number;
  onEvent: (e: AgentEvent) => void;
}

// Three capital letters that are words, not airports, in a question ("THE", "USA"); some are real IATA codes of small airports.
const NOT_AIRPORTS = new Set([
  "THE",
  "AND",
  "FOR",
  "ALL",
  "ANY",
  "NOT",
  "BUT",
  "HOW",
  "WHY",
  "WHO",
  "USA",
  "FAA",
  "CEO",
  "SUN",
  "CAN",
  "TOP",
]);
const NAMED_MAX = 3; // airports shown
const NAMED_TRIED = 8; // codes looked up at most

/**
 * With no model at all, the code still looks up the airports the question names by code: facts without an explanation.
 * Only an exact code of an airport with an FAA hub class (non-hubs included) counts, and the first 3 are shown. The model calls may have
 * used the whole deadline, so the lookups get a short fixed grace past it (LOOKUP_GRACE_MS) and stop there.
 * Returns true when the question named more airports than it shows.
 */
async function lookupNamedAirports(message: string, run: Run): Promise<boolean> {
  const lookup = run.tools.get("lookup_airport");
  const codes = [...new Set(message.match(/\b[A-Z]{3}\b/g) ?? [])].filter((c) => !NOT_AIRPORTS.has(c)).slice(0, NAMED_TRIED);
  const until = run.deadline + LOOKUP_GRACE_MS;
  let found = 0;
  for (const query of lookup ? codes : []) {
    if (run.now() >= until) break;
    try {
      const result = (await withDeadline(lookup!.run({ query }, { data: run.data }), until - run.now())) as {
        matches?: { iata: string; hub: string | null }[];
      };
      const airport = result.matches?.[0];
      if (airport?.iata !== query || !airport.hub) continue; // an exact code with a hub class only: never a name search
      if (++found <= NAMED_MAX) run.allToolResults.push({ name: lookup!.name, input: { query }, result });
    } catch {
      // not an airport, out of time, or the database failed: nothing to add
    }
  }
  return found > NAMED_MAX;
}

// Sent with the last call of an attempt, which gets no tools. Without it a model may still try to call one (seen live), and the attempt is lost.
const LAST_STEP: Message = {
  role: "system",
  content:
    "No more tool calls are possible in this turn. Answer now, in text, from the tool results above. If something is still missing, say what is missing.",
};

/** What one attempt may quote: a number or link from another model's tool results does not count. */
interface Evidence {
  known: string[]; // every value whose numbers the answer may use: the question and tool results (never the model's own tool arguments)
  urls: Set<string>; // links the tool results (sources included) or the user gave: the answer may quote these as they are
  toolResults: ToolResult[]; // the same results with `full` kept: the UI draws from these, the model never sees `full`
}

/** One model, up to MAX_STEPS calls. Throws LlmError when the model fails, so ask() can move on. */
async function attempt(provider: LlmProvider, messages: Message[], specs: ToolSpec[], run: Run, evidence: Evidence) {
  let badTurns = 0; // model turns in this attempt with at least one invalid tool call
  let retried = false; // a 5xx is often gone a second later: the same model is asked once more, once per attempt
  for (let steps = 1; steps <= MAX_STEPS && run.modelCalls < MAX_MODEL_CALLS; steps++) {
    if (run.now() >= run.deadline) throw new LlmError("timeout", "the question ran out of time");
    const t0 = run.now();
    run.modelCalls++; // counted before the call: a failed call also uses quota
    // The last call we can afford (of this model, or of the whole question) gets no tools: the model can only write text, so it answers from what it has.
    // Asked again for the retry: the retry may be the last call of the whole question.
    const isLast = () => steps === MAX_STEPS || run.modelCalls === MAX_MODEL_CALLS;
    const call = () =>
      withDeadline(
        provider.complete(isLast() ? { messages: [...messages, LAST_STEP], tools: [] } : { messages, tools: specs }),
        run.deadline - run.now(),
      );
    let turn: ModelTurn;
    try {
      turn = await call();
    } catch (err) {
      const transient = err instanceof LlmError && err.kind === "server";
      if (!transient || retried || run.modelCalls >= MAX_MODEL_CALLS || run.now() >= run.deadline) throw err;
      retried = true;
      run.modelCalls++; // the retry is a model call like any other: it counts against the cap
      run.onEvent({ type: "retry", provider: provider.name, model: provider.model, after: err.kind });
      turn = await call();
    }
    run.usage.inputTokens += turn.usage.inputTokens;
    run.usage.outputTokens += turn.usage.outputTokens;
    run.onEvent({ type: "step", provider: provider.name, finish: turn.finish, usage: turn.usage, ms: run.now() - t0 });

    if (turn.finish === "length") throw new LlmError("truncated", "the answer hit the token cap");
    if (!turn.toolCalls.length) {
      const reply = groupDigits(turn.text.trim());
      if (!reply) throw new LlmError("empty", "the model sent no text");
      guard(reply, provider.name, run, evidence);
      return { reply, steps, finish: turn.finish };
    }
    if (isLast()) break; // a tool call although no tools were offered: nothing left to run it with
    messages.push(turn.message); // unchanged: the provider may need fields we do not understand
    // Independent tool calls run in parallel; the results go back together. Calls beyond the cap get an error result.
    // Each call has its own deadline, so one slow tool does not throw away the results of the fast ones.
    const left = run.deadline - run.now();
    const outcomes = await Promise.all(
      turn.toolCalls.map((c, i) =>
        withDeadline(execute(c, run, evidence, i < MAX_TOOL_CALLS_PER_TURN), left).catch(() => timedOut(c, left)),
      ),
    );
    for (const [i, o] of outcomes.entries()) record(turn.toolCalls[i]!, o, run, evidence); // in call order, not in the order they finished
    messages.push(...outcomes.map((o) => o.message));
    if (outcomes.some((o) => o.invalid) && ++badTurns >= 2) throw new LlmError("client", "the model sent invalid tool arguments twice");
  }
  // Out of steps or calls: this model fails like any other, so the next one can try and the last resort is data mode.
  throw new LlmError("step_limit", `no answer after ${run.modelCalls} model calls`);
}

/** The number guard: an answer with a number that is not in the tool results fails the model, and ask() moves to the next one. */
function guard(reply: string, provider: string, run: Run, evidence: Evidence): void {
  const { ok, unverified } = checkAnswer(reply, collectNumbers(evidence.known), evidence.urls);
  if (ok) return;
  run.onEvent({ type: "guard", provider, unverified, blocked: true });
  throw new LlmError("unverified", `numbers not in the tool results: ${unverified.join(", ")}`);
}

/** A model call that is still running when the question's time is up counts as a timeout. */
function withDeadline<T>(call: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<never>(
    (_, reject) => (timer = setTimeout(() => reject(new LlmError("timeout", "the question ran out of time")), Math.max(ms, 1))),
  );
  return Promise.race([call, late]).finally(() => clearTimeout(timer));
}

/** What one tool call came to. `out` is the full result of a call that worked; nothing is recorded until all calls of the turn are done. */
interface Executed {
  message: Message;
  invalid: boolean;
  outcome: "ok" | "error";
  ms: number;
  out?: Record<string, unknown>;
}

/** The result of a tool call that was still running when the question's time ran out. */
const timedOut = (call: ToolCall, ms: number): Executed => ({
  message: { role: "tool", tool_call_id: call.id, content: "Error: the tool ran out of time." },
  invalid: false,
  outcome: "error",
  ms,
});

/** Runs one tool call. `invalid` is true when the model's arguments failed the schema. */
async function execute(call: ToolCall, run: Run, evidence: Evidence, allowed: boolean): Promise<Executed> {
  const t0 = run.now();
  const done = (outcome: "ok" | "error", content: string, extra: { invalid?: boolean; out?: Record<string, unknown> } = {}): Executed => ({
    message: { role: "tool", tool_call_id: call.id, content },
    invalid: extra.invalid ?? false,
    outcome,
    ms: run.now() - t0,
    out: extra.out,
  });

  if (!allowed)
    return done("error", `Error: too many tool calls in one turn (max ${MAX_TOOL_CALLS_PER_TURN}). Ask for fewer airports at once.`);

  const tool = run.tools.get(call.name);
  if (!tool) return done("error", `Unknown tool: ${call.name}`);

  // The model's arguments are untrusted input: check them against the schema first.
  const parsed = tool.schema.safeParse(call.input);
  if (!parsed.success) return done("error", `Invalid input: ${z.prettifyError(parsed.error)}`, { invalid: true });

  try {
    const out = (await tool.run(parsed.data, { data: run.data, known: () => collectNumbers(evidence.known) })) as Record<string, unknown>;
    // A tool may return a long `full` copy next to the short one; the model only gets the short one.
    const { full: _full, ...forModel } = out;
    return done("ok", JSON.stringify(forModel), { out });
  } catch (err) {
    if (!(err instanceof ToolError)) console.error("tool failed", call.name, errorMessage(err)); // a bug: the log has it, the model and the client do not
    return done("error", `Error: ${err instanceof ToolError ? err.message : "internal error"}`);
  }
}

/** Writes one finished tool call into the run: the call list, the trace, and (when it worked) the evidence the answer may quote. */
function record(call: ToolCall, e: Executed, run: Run, evidence: Evidence): void {
  run.toolCalls.push({ name: call.name, outcome: e.outcome });
  run.onEvent({ type: "tool", name: call.name, input: call.input, outcome: e.outcome, ms: e.ms });
  if (!e.out) return;
  const { full: _full, ...forModel } = e.out;
  const result = { name: call.name, input: call.input, result: e.out };
  evidence.toolResults.push(result);
  run.allToolResults.push(result);
  collectUrls(forModel, evidence.urls);
  evidence.known.push(...dataOnly(forModel)); // results only: a model-chosen argument (a weight of 0.433) must not make "43.3%" look verified
}
