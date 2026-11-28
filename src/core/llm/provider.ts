// What the agent needs from a model, and nothing more. Messages use the OpenAI chat format, because
// every provider we call speaks it (Gemini and Groq both have an OpenAI-compatible endpoint).

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>; // JSON Schema
}

export interface ToolCall {
  id: string;
  name: string;
  input: unknown; // untrusted: validated with zod before use
}

/** One chat message. The assistant message is kept exactly as the provider sent it and sent back unchanged. */
export interface Message {
  role: "system" | "user" | "assistant" | "tool";
  content?: string | null;
  tool_call_id?: string;
  [extra: string]: unknown;
}

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface ModelTurn {
  message: Message; // the raw assistant message, to append to the conversation
  text: string;
  toolCalls: ToolCall[];
  finish: string; // finish_reason: "stop", "tool_calls", "length", ...
  usage: Usage;
}

export interface LlmProvider {
  readonly name: string; // "gemini", "groq", "mock"
  readonly model: string;
  complete(req: { messages: Message[]; tools: ToolSpec[]; timeoutMs?: number }): Promise<ModelTurn>; // timeoutMs: this call only (default MODEL_TIMEOUT_MS)
}

/** Remove what must never reach a log or a screen from a provider's error text: organisation and project ids, emails, key-shaped tokens. */
export function sanitizeError(text: string): string {
  return text
    .replace(/\borg[_-][A-Za-z0-9]+/gi, "org_***")
    .replace(/\bprojects?\/[\w-]+/gi, "project/***")
    .replace(/\bproject_number:\s*\d+/gi, "project_number:***")
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "***@***")
    .replace(/\b(?:gsk_|AIza|sk-|xai-|ghp_)[-_A-Za-z0-9]{8,}/g, "***")
    .replace(/\b(?:AQ|ya29)\.[-_.A-Za-z0-9]{8,}/g, "***") // tokens with dots after a known prefix
    .replace(/\b(key|token)(\s*[=:]\s*)(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{20,}/gi, "$1$2***")
    .replace(/(?<![\w/.-])(?=[A-Za-z0-9_]*\d)(?=[A-Za-z0-9_]*[A-Za-z])[A-Za-z0-9_]{32,}(?![\w/.-])/g, "***"); // a long mixed token, not a name with - / .
}

export type FailKind =
  "timeout" | "rate_limit" | "server" | "auth" | "client" | "empty" | "bad_json" | "truncated" | "unverified" | "step_limit";

/** A model call that failed in a way the fallback chain understands. */
export class LlmError extends Error {
  constructor(
    readonly kind: FailKind,
    detail: string,
    readonly status?: number,
    readonly retryAfterMs?: number, // a 429 that said when to come back (the eval runner waits this long; the live chain moves on instead)
  ) {
    super(`${kind}: ${sanitizeError(detail)}`);
  }
}
