// ask(): one user turn, from the question to a checked answer. The model chain, the tool loop, the number guard and data mode meet here.

import { z } from "zod";
import { buildSystemPrompt } from "../../../prompts/system.js";
import {
  COOLDOWN_MS,
  FIRST_CALL_TIMEOUT_MS,
  LOOKUP_GRACE_MS,
  MAX_MODEL_CALLS,
  MAX_STEPS,
  MAX_TOOL_CALLS_PER_TURN,
  MIN_CALL_MS,
  MODEL_TIMEOUT_MS,
  REQUEST_TIMEOUT_MS,
} from "../../limits.js";
import type { DataStore } from "../data/store.js";
import type { AgentEvent } from "../events.js";
import { LlmError, type LlmProvider, type Message, type ModelTurn, type ToolCall, type ToolSpec, type Usage } from "../llm/provider.js";
import { groupDigits } from "../format.js";
import { detectLang, fixedReply, noModelReply, notFoundReply, type Lang } from "../lang.js";
import { errorMessage } from "../errorMessage.js";
import { dataSummary } from "./dataSummary.js";
import { declinedPart } from "./declined.js";
import { isResting, rest, shouldFallback } from "./fallback.js";
import {
  checkAnswer,
  checkAttribution,
  collectNumbers,
  collectOwned,
  collectRunways,
  collectUrls,
  dataOnly,
  type Owned,
} from "./numberGuard.js";
import { answerFromCode } from "./router.js";
import { AirportNotFound, toSpec, ToolError, type ToolDef } from "./tools.js";

// The agent loop: user message -> model -> (tool calls -> results)* -> answer.
// Two things get one more call on the same model: a 5xx (or a stalled first call when no other model is left), and an answer the number guard blocked
// (with a short note naming the numbers). Any other failure, or a second one, restarts the turn on the next model of the chain.

/** What ask() needs from its caller. The core reads no environment and no disk, so the CLI and the Worker pass these in. */
export interface AskDeps {
  providers: LlmProvider[]; // the chain, best first
  tools: ToolDef[];
  data: DataStore;
  // The next two exist for tests; production uses the defaults.
  now?: () => number; // clock for the cooldown and the request deadline
  timeoutMs?: number; // the whole question (default REQUEST_TIMEOUT_MS)
}

/** One tool call that worked: its name, its input and its whole result, `full` included. */
export interface ToolResult {
  name: string;
  input: unknown;
  result: Record<string, unknown>;
}

/** One earlier turn of the conversation, as plain text. The tool calls and results of earlier turns are not kept. */
export type ChatTurn = { role: "user" | "assistant"; content: string };

/** One question, with the earlier turns when it is part of a conversation. ask() does not trim the history: the caller does (trimHistory). */
export interface AskInput {
  message: string;
  history?: ChatTurn[];
}

/**
 * The reply and how it was reached. In data mode (no model produced a verified answer) `provider` is "none", `steps` is 0,
 * `finish` and `stoppedBy` are "data_mode", and `toolResults` holds the results of every attempt.
 */
export interface AskResult {
  reply: string;
  provider: string; // the model that answered ("none" in data mode)
  attempts: string[]; // every model tried, in order
  steps: number; // model calls in the answering attempt
  toolCalls: { name: string; outcome: "ok" | "error" }[]; // every call of every attempt, not only the answering one
  toolResults: ToolResult[]; // every successful tool result in full (with `full`), for the table and the sources
  usage: Usage; // all attempts together
  // the finish reason of the answering model call, or "data_mode"
  finish: string;
  stoppedBy?: "data_mode"; // set when no model produced a verified answer
  latencyMs: number;
}

/**
 * Answers one question. A model failure never throws: there is always a reply. Only an error that is not a model failure
 * (a bug in our code) is reported as "crash" and thrown.
 *
 * The flow:
 * 1. The model chain. The providers are tried in order. A model resting after a 429 is skipped. Every model starts clean:
 *    the system prompt, the earlier turns, the question, and its own evidence (the numbers and links its answer may quote).
 *    A model is not started with fewer than two model calls left, or with less than `minCallMs` left of the deadline.
 * 2. The tool loop (attempt()). One model is called up to MAX_STEPS times, plus the rewrite and the
 *    one retry after a 5xx or a stall below. Its tool calls are checked against the tool's schema
 *    and run in parallel, and the results go back to it. The last call it can have is sent without tools, so it must be text.
 * 3. The number guard. A text answer is checked: every number in it must come from this attempt's tool results, the
 *    question or the short reference list (years, 100, 85, ...); bare whole numbers up to 12 are not checked. A blocked answer gets one rewrite on the same model, with a note that names the numbers. A second blocked
 *    answer fails the model with "unverified".
 * 4. The fallback. Any model failure (an LlmError) restarts the turn on the next model. A 429 also rests that model for
 *    COOLDOWN_MS. Before that, a 5xx gets one more call on the same model, and so does a stalled first call when no other model is left.
 * 5. The data-only reply. When no model answered, the code writes the reply. With tool results from any attempt: a fixed line
 *    and the results as plain lines (dataSummary). With none: the fixed line for a blocked answer or for the step limit, or else
 *    the list of models tried, plus whatever the code can look up by itself (answerFromCode). Before that body come one line for
 *    a part the agent never answers (declinedPart) and one for airports the user named that were not found.
 *
 * The whole question has MAX_MODEL_CALLS model calls and REQUEST_TIMEOUT_MS. `onEvent` gets every step, for the trace and
 * the progress lines. The answer text is never an event: it is only returned, after the guard.
 */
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
    notFound: new Set(),
    deadline: started + (deps.timeoutMs ?? REQUEST_TIMEOUT_MS),
    minCallMs: Math.min(MIN_CALL_MS, (deps.timeoutMs ?? REQUEST_TIMEOUT_MS) / 10), // 3 s of the 45 s; a test with a short deadline keeps the proportion
    lang,
    now,
    onEvent,
  };
  const specs = deps.tools.map(toSpec);
  const system = buildSystemPrompt(lang); // a Hebrew question also gets the Hebrew terms
  const attempts: string[] = [];

  const failures = new Set<string>(); // why models failed, to pick the honest reply when no data was fetched
  const tried: string[] = []; // one plain line per model that did not answer ("gemini-3.8-flash: rate limit"), for the no-model reply

  // A model resting after a 429 is skipped; when all of them rest, the loop skips them all and the fixed reply follows.
  const idOf = (p: LlmProvider) => `${p.name}:${p.model}`; // rests and traces are per model: a and c are both "gemini" but never share a cooldown
  for (const [i, provider] of deps.providers.entries()) {
    // A new model needs at least two calls (look up, then answer): with one left it would get no tools and could only answer without data.
    // With almost no time left it is not started either: it would only add a "timeout" it never earned to the list of models tried.
    if (run.modelCalls >= MAX_MODEL_CALLS - 1 || run.deadline - now() < run.minCallMs) break;
    const id = idOf(provider);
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
    const evidence: Evidence = {
      known: [input.message],
      urls: collectUrls(input.message),
      runways: new Set(),
      toolResults: [],
      owned: { byAirport: new Map(), shared: [] },
    }; // numbers and links the user typed are allowed in the answer
    const messages: Message[] = [{ role: "system", content: system }, ...(input.history ?? []), { role: "user", content: input.message }];
    try {
      const lastModel = !deps.providers.slice(i + 1).some((p) => !isResting(idOf(p), now())); // nobody left to fall back to
      const r = await attempt(provider, messages, specs, run, evidence, lastModel);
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
  // Two things the code can still say by itself come first: what the agent never answers (contact details, who runs an airport),
  // and an airport that lookup_airport did not find.
  const declined = declinedPart(input.message);
  let body: string;
  if (run.allToolResults.length) body = `${fixedReply("dataMode", lang)}\n${dataSummary(run.allToolResults)}`;
  else if (failures.has("unverified")) body = fixedReply("unverified", lang);
  else if (failures.has("step_limit")) body = fixedReply("stepLimit", lang);
  else {
    body = noModelReply(lang, tried);
    const more = await answerFromCode(input.message, (name, toolInput, keep) => runByCode(run, name, toolInput, keep));
    if (run.allToolResults.length) body += `\n${fixedReply("noModelData", lang)}\n${dataSummary(run.allToolResults)}`;
    if (more) body += `\n${fixedReply("noModelMore", lang)}`;
  }
  // Only names the user typed, as whole words, are repeated: a query a model made up is not.
  const missing = [...run.notFound].filter((q) => hasWholeWord(input.message, q)).slice(0, NOT_FOUND_MAX);
  // A declined part never hides the data part: its one line comes first. With nothing at all to show, the scope reply stands alone.
  const nothingToShow = !run.allToolResults.length && !missing.length;
  const reply =
    declined?.alone && nothingToShow
      ? fixedReply(declined.alone, lang)
      : [declined && fixedReply(declined.line, lang), missing.length && notFoundReply(lang, missing), body].filter(Boolean).join("\n");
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

const NOT_FOUND_MAX = 3; // airports named as not found in a data-mode reply
/** Is `word` in the text as a whole word, in any case? "XQZ" is in "about XQZ.", not in "XQZA" or "AXQZ". */
const hasWholeWord = (text: string, word: string): boolean =>
  new RegExp(`(?<![\\p{L}\\p{N}])${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?![\\p{L}\\p{N}])`, "iu").test(text);

/** The state of one question, shared by all its attempts: the counters, the deadline, and everything the tools returned. */
interface Run {
  tools: Map<string, ToolDef>;
  data: DataStore;
  modelCalls: number;
  usage: Usage;
  toolCalls: AskResult["toolCalls"];
  allToolResults: ToolResult[]; // every attempt's results: data mode shows these when no model answers
  notFound: Set<string>; // what lookup_airport was asked for and did not find, in any attempt: data mode says so
  deadline: number; // the whole question must be done by then
  minCallMs: number; // with less time left, no new model, retry or rewrite is started
  lang: Lang;
  now: () => number;
  onEvent: (e: AgentEvent) => void;
}

/**
 * A tool run by the code itself when no model answered: the input is checked against the schema like a model's, and a result that is kept
 * is recorded for data mode, and so is a 3-letter code that is not an airport. The model calls may have used the whole deadline, so these database reads get a short fixed grace past it
 * (LOOKUP_GRACE_MS) and stop there. Undefined when the tool is missing, refuses the input, fails or runs out of time.
 */
async function runByCode(run: Run, name: string, input: unknown, keep: boolean): Promise<Record<string, unknown> | undefined> {
  const tool = run.tools.get(name);
  const parsed = tool?.schema.safeParse(input);
  const left = run.deadline + LOOKUP_GRACE_MS - run.now();
  if (!tool || !parsed?.success || left <= 0) return undefined;
  const t0 = run.now();
  try {
    const result = (await withDeadline(tool.run(parsed.data, { data: run.data }), left)) as Record<string, unknown>;
    if (keep) {
      run.toolCalls.push({ name, outcome: "ok" });
      run.onEvent({ type: "tool", name, input, outcome: "ok", ms: run.now() - t0 });
      run.allToolResults.push({ name, input, result });
    }
    return result;
  } catch (err) {
    // The code tries every capitalised word as a name ("Tell"), so only a 3-letter code that is not an airport is worth telling the user.
    if (err instanceof AirportNotFound && /^[A-Z]{3}$/.test(err.query)) run.notFound.add(err.query);
    return undefined; // not an airport, out of time, or the database failed: nothing to add
  }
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
  runways: Set<string>; // runways the tool results named ("28R"): only these are names in the answer, any other is a number
  toolResults: ToolResult[]; // the same results with `full` kept: the UI draws from these, the model never sees `full`
  owned: Owned; // the same values by airport, so a number written next to one airport should be that airport's (watch mode) (checkAttribution)
}

/** One model, up to MAX_STEPS calls. Throws LlmError when the model fails, so ask() can move on. */
async function attempt(provider: LlmProvider, messages: Message[], specs: ToolSpec[], run: Run, evidence: Evidence, lastModel: boolean) {
  let badTurns = 0; // model turns in this attempt with at least one invalid tool call
  let retried = false; // a 5xx or a stalled call is often gone a second later: the same model is asked once more, once per attempt
  let corrected = false; // the number guard blocked an answer and the model was asked to rewrite it, once per attempt
  // The rewrite is one step more than MAX_STEPS when the blocked answer came on the last step.
  for (let steps = 1; steps <= MAX_STEPS + (corrected ? 1 : 0) && run.modelCalls < MAX_MODEL_CALLS; steps++) {
    if (run.now() >= run.deadline) throw new LlmError("timeout", "the question ran out of time");
    const t0 = run.now();
    run.modelCalls++; // counted before the call: a failed call also uses quota
    // The last call we can afford (of this model, or of the whole question) gets no tools: the model can only write text, so it answers from what it has.
    // Asked again for the retry: the retry may be the last call of the whole question.
    const isLast = () => steps >= MAX_STEPS || run.modelCalls === MAX_MODEL_CALLS;
    const callTimeout = steps === 1 ? FIRST_CALL_TIMEOUT_MS : MODEL_TIMEOUT_MS; // the first call only picks tools: a slow one is a stalled one
    const left = () => run.deadline - run.now();
    // The provider gets what is left of the question as its timeout, so its request is aborted at the deadline; withDeadline covers a provider that ignores it.
    const call = () => {
      const timeoutMs = Math.max(1, Math.min(callTimeout, left()));
      return withDeadline(
        provider.complete(isLast() ? { messages: [...messages, LAST_STEP], tools: [], timeoutMs } : { messages, tools: specs, timeoutMs }),
        left(),
      );
    };
    let turn: ModelTurn;
    try {
      turn = await call();
    } catch (err) {
      const kind = err instanceof LlmError ? err.kind : undefined;
      // A timeout is retried only for the first call (the stall that was measured), and only when no other model is left and twice
      // the time it had remains: otherwise the next model, or the data, is the better use of it.
      const stalled = kind === "timeout" && steps === 1 && lastModel && left() >= 2 * callTimeout;
      if (!kind || !(kind === "server" || stalled) || retried || run.modelCalls >= MAX_MODEL_CALLS || left() < run.minCallMs) throw err;
      retried = true;
      run.modelCalls++; // the retry is a model call like any other: it counts against the cap
      run.onEvent({ type: "retry", provider: provider.name, model: provider.model, after: kind });
      turn = await call();
    }
    run.usage.inputTokens += turn.usage.inputTokens;
    run.usage.outputTokens += turn.usage.outputTokens;
    run.onEvent({ type: "step", provider: provider.name, finish: turn.finish, usage: turn.usage, ms: run.now() - t0 });

    if (turn.finish === "length") throw new LlmError("truncated", "the answer hit the token cap");
    if (!turn.toolCalls.length) {
      const reply = groupDigits(turn.text.trim());
      if (!reply) throw new LlmError("empty", "the model sent no text");
      const unverified = guard(reply, provider.name, run, evidence);
      if (!unverified.length) return { reply, steps, finish: turn.finish };
      // The model gets one chance to rewrite the answer; a second blocked answer, or no call or time left, fails the model.
      if (corrected || run.modelCalls >= MAX_MODEL_CALLS || left() < run.minCallMs)
        throw new LlmError("unverified", `numbers not in the tool results: ${unverified.join(", ")}`);
      corrected = true;
      run.onEvent({ type: "retry", provider: provider.name, model: provider.model, after: "unverified" });
      messages.push(turn.message, { role: "user", content: correction(unverified) }); // the note quotes the numbers, but it is not evidence: they stay unverified
      continue;
    }
    if (isLast()) break; // a tool call although no tools were offered: nothing left to run it with
    messages.push(turn.message); // unchanged: the provider may need fields we do not understand
    // Independent tool calls run in parallel; the results go back together. Calls beyond the cap get an error result.
    // Each call has its own deadline, so one slow tool does not throw away the results of the fast ones.
    const toolTime = left();
    const outcomes = await Promise.all(
      turn.toolCalls.map((c, i) =>
        withDeadline(execute(c, run, evidence, i < MAX_TOOL_CALLS_PER_TURN), toolTime).catch(() => timedOut(c, toolTime)),
      ),
    );
    for (const [i, o] of outcomes.entries()) record(turn.toolCalls[i]!, o, run, evidence); // in call order, not in the order they finished
    messages.push(...outcomes.map((o) => o.message));
    run.onEvent({ type: "results", provider: provider.name });
    if (outcomes.some((o) => o.invalid) && ++badTurns >= 2) throw new LlmError("client", "the model sent invalid tool arguments twice");
  }
  // Out of steps or calls: this model fails like any other, so the next one can try and the last resort is data mode.
  throw new LlmError("step_limit", `no answer after ${run.modelCalls} model calls`);
}

/** The number guard: the numbers of an answer that are not in the tool results (as written). Any such number blocks the answer. */
function guard(reply: string, provider: string, run: Run, evidence: Evidence): string[] {
  const { ok, unverified } = checkAnswer(reply, collectNumbers(evidence.known), evidence.urls, evidence.runways);
  if (!ok) run.onEvent({ type: "guard", provider, unverified, blocked: true });
  // Watch mode: a number written next to one airport that is another airport's ("MIA grew 14%" when 14% is BOS's) is
  // recorded in the trace and the audit log, but does not block. A review found too many correct answers it would block
  // (route lists, "it", unnamed peers); docs/number-guard.md has the cases. It blocks once those are fixed.
  const misplaced = checkAttribution(reply, evidence.owned, evidence.known[0] ?? "", evidence.urls, evidence.runways).filter(
    (m) => !unverified.includes(m.replace(/ \([A-Z0-9]+\)$/, "")),
  );
  if (misplaced.length) run.onEvent({ type: "guard", provider, unverified: misplaced, blocked: false });
  return ok ? [] : unverified;
}

/** What the model is told after a blocked answer. Written by the code, so it is sent as it is; at most 5 numbers are named. */
const correction = (unverified: string[]): string =>
  `Your answer contained numbers not in the tool results: ${unverified.slice(0, 5).join(", ")}. Rewrite it using only numbers from the tool results; never give phone numbers or contacts.`;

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
    if (err instanceof AirportNotFound) run.notFound.add(err.query);
    if (!(err instanceof ToolError)) console.error("tool failed", call.name, errorMessage(err)); // a bug: the log has it, the model and the client do not
    return done("error", `Error: ${err instanceof ToolError ? err.message : "internal error"}`);
  }
}

/** The airports a tool result is about, for the progress line. Read from the result the database gave, never from what the model typed. */
function codesOf(out: Record<string, unknown> = {}): string[] {
  const about = (out.matches ?? out.airports ?? [out]) as { iata?: unknown; airport?: unknown }[];
  if (!Array.isArray(about)) return [];
  return about.map((a) => a?.iata ?? a?.airport).filter((c): c is string => typeof c === "string" && /^[A-Z0-9]{3}$/.test(c));
}

/** Writes one finished tool call into the run: the call list, the trace, and (when it worked) the evidence the answer may quote. */
function record(call: ToolCall, e: Executed, run: Run, evidence: Evidence): void {
  run.toolCalls.push({ name: call.name, outcome: e.outcome });
  const rows = call.name === "score_airports" ? (e.out?.full as { rows?: unknown[] } | undefined)?.rows?.length : undefined;
  run.onEvent({ type: "tool", name: call.name, input: call.input, outcome: e.outcome, ms: e.ms, rows, codes: codesOf(e.out) });
  if (!e.out) return;
  const { full: _full, ...forModel } = e.out;
  const result = { name: call.name, input: call.input, result: e.out };
  evidence.toolResults.push(result);
  run.allToolResults.push(result);
  collectUrls(forModel, evidence.urls);
  collectRunways(forModel, evidence.runways);
  collectOwned(forModel, evidence.owned);
  evidence.known.push(...dataOnly(forModel)); // results only: a model-chosen argument (a weight of 0.433) must not make "43.3%" look verified
}
