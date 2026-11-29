// OpenAiCompatProvider: the one real LlmProvider. It calls a chat-completions endpoint and turns every failure into an LlmError.

import { errorMessage } from "../errorMessage.js";
import { MAX_TOKENS, MODEL_TIMEOUT_MS } from "../../limits.js";
import { LlmError, sanitizeError, type LlmProvider, type Message, type ToolCall, type ToolSpec, type ModelTurn } from "./provider.js";

// One adapter for every provider that speaks the OpenAI chat format (Gemini and Groq both do).
// Plain fetch, no SDK: no hidden retries (the agent loop makes the one retry and the fallback, both in the trace), and the same code runs in Node and in a Worker.

/** What one model needs: where it is, its key, and the settings that differ between providers. */
export interface CompatOptions {
  name: string; // "gemini" | "groq"
  model: string;
  url: string; // full chat-completions URL
  apiKey: string;
  effort: string; // reasoning_effort for this model
  stripReasoning?: boolean; // Groq returns 400 if its own `reasoning` field is sent back
  // used when a call gives no timeout of its own; without it MODEL_TIMEOUT_MS
  timeoutMs?: number;
  fetch?: typeof fetch; // injected, so tests run without a network
}

// Looked for in the raw body: Gemini puts the day in details[].quotaId, far past the 200 characters kept in the message.
const DAILY_QUOTA = /per ?day|\bTPD\b|\bRPD\b/i;

/**
 * One model behind an OpenAI-compatible endpoint. complete() makes exactly one HTTP request and never retries.
 * Every failure is thrown as an LlmError with a kind: no reply in time (timeout), a network error (server), an HTTP error
 * (rate_limit, auth, server or client, by status), a reply that is not JSON or has a tool call without a function (bad_json),
 * and a reply with no text and no tool call (empty). The error text is cut and cleaned of ids and keys (sanitizeError).
 */
export class OpenAiCompatProvider implements LlmProvider {
  readonly name: string;
  readonly model: string;

  constructor(private o: CompatOptions) {
    this.name = o.name;
    this.model = o.model;
  }

  /** One chat call. The timeout is the call's `timeoutMs`, else the provider's, else MODEL_TIMEOUT_MS, and it covers reading the body. */
  async complete({ messages, tools, timeoutMs }: { messages: Message[]; tools: ToolSpec[]; timeoutMs?: number }): Promise<ModelTurn> {
    const timeout = timeoutMs ?? this.o.timeoutMs ?? MODEL_TIMEOUT_MS;
    const body = {
      model: this.o.model,
      messages: this.o.stripReasoning ? messages.map(withoutReasoning) : messages,
      reasoning_effort: this.o.effort,
      max_tokens: MAX_TOKENS,
      ...(tools.length && {
        tools: tools.map((t) => ({ type: "function", function: { name: t.name, description: t.description, parameters: t.inputSchema } })),
      }),
    };

    // The timeout signal also covers reading the body, so fetch and res.text() sit in the same try.
    let res: Response;
    let raw: string;
    try {
      res = await (this.o.fetch ?? fetch)(this.o.url, {
        method: "POST",
        headers: { "content-type": "application/json", authorization: `Bearer ${this.o.apiKey}` },
        body: JSON.stringify(body),
        signal: AbortSignal.timeout(timeout),
      });
      raw = await res.text();
    } catch (err) {
      if (err instanceof Error && (err.name === "TimeoutError" || err.name === "AbortError"))
        throw new LlmError("timeout", `no answer in ${timeout} ms`);
      throw new LlmError("server", `network error: ${errorMessage(err)}`);
    }

    if (!res.ok)
      throw new LlmError(
        failKind(res.status),
        `HTTP ${res.status} ${sanitizeError(raw).slice(0, 200)}${DAILY_QUOTA.test(raw) ? " [daily quota]" : ""}`,
        res.status,
        res.status === 429 ? retryAfterMs(res.headers.get("retry-after"), raw) : undefined,
      );

    let json: ChatCompletion;
    try {
      json = JSON.parse(raw);
    } catch {
      throw new LlmError("bad_json", `reply is not JSON: ${raw.slice(0, 80)}`);
    }

    const choice = json.choices?.[0];
    const message = choice?.message;
    if (!choice || !message) throw new LlmError("empty", "no choices in the reply");
    const toolCalls: ToolCall[] = (message.tool_calls ?? []).map((c: any) => {
      if (typeof c?.function?.name !== "string") throw new LlmError("bad_json", "tool call without a function"); // the chain tries the next model
      return { id: c.id, name: c.function.name, input: parseArguments(c.function.arguments) };
    });
    const text = typeof message.content === "string" ? message.content : "";
    if (!toolCalls.length && !text.trim()) throw new LlmError("empty", "no text and no tool call");

    return {
      message, // kept exactly as received, including tool_calls[i].extra_content (Gemini's thought signature)
      text,
      toolCalls,
      finish: choice.finish_reason ?? "stop",
      usage: { inputTokens: json.usage?.prompt_tokens ?? 0, outputTokens: json.usage?.completion_tokens ?? 0 },
    };
  }
}

/** The fields of a chat-completions reply that are read. */
interface ChatCompletion {
  choices?: { message?: Message & { tool_calls?: any[] }; finish_reason?: string }[];
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

/**
 * How long a 429 asks us to wait: the retry-after header (seconds), or the text Groq writes ("Please try again in 1m5.3s", "in 870ms").
 * Undefined when neither is there, or when the number cannot be read ("1.2.3s").
 */
export function retryAfterMs(header: string | null, body: string): number | undefined {
  const seconds = header === null || header.trim() === "" ? NaN : Number(header);
  if (Number.isFinite(seconds) && seconds >= 0) return Math.ceil(seconds * 1000);
  const m = /try again in\s+(?:(\d+)h)?(?:(\d+)m(?!s))?(?:([\d.]+)s)?(?:([\d.]+)ms)?/i.exec(body);
  if (!m || m.slice(1).every((x) => x === undefined)) return undefined;
  const [h, min, s, ms] = m.slice(1).map((x) => Number(x ?? 0));
  const total = Math.ceil(h! * 3_600_000 + min! * 60_000 + s! * 1000 + ms!);
  return Number.isFinite(total) ? total : undefined;
}

/** The failure kind of an HTTP status: 429 is rate_limit, 401 and 403 are auth, 500 and up is server, anything else is client. */
function failKind(status: number) {
  if (status === 429) return "rate_limit";
  if (status === 401 || status === 403) return "auth";
  return status >= 500 ? "server" : "client";
}

/** The model sends arguments as a JSON string. Bad JSON becomes undefined, so zod rejects it like any bad input. */
function parseArguments(args: string): unknown {
  try {
    return JSON.parse(args || "{}");
  } catch {
    return undefined;
  }
}

/** The message without its `reasoning` field, for a provider that refuses its own field when it is sent back. */
function withoutReasoning(m: Message): Message {
  const { reasoning: _dropped, ...rest } = m;
  return rest as Message;
}
