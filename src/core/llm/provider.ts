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
  complete(req: { messages: Message[]; tools: ToolSpec[] }): Promise<ModelTurn>;
}

/** Remove what must never reach a log or a screen from a provider's error text: organisation ids, emails, key-like tokens. */
export function sanitizeError(text: string): string {
  return text
    .replace(/\borg_[A-Za-z0-9]+/g, "org_***")
    .replace(/[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g, "***@***")
    .replace(/\b(?:sk|gsk|AIza|ghp|xox[a-z]|key|tok(?:en)?)[-_A-Za-z0-9]{8,}/g, "***")
    .replace(/\b(?=[A-Za-z0-9_-]*\d)(?=[A-Za-z0-9_-]*[A-Za-z])[A-Za-z0-9_-]{24,}\b/g, "***"); // any long mixed token
}

export type FailKind = "timeout" | "rate_limit" | "server" | "auth" | "client" | "empty" | "bad_json" | "truncated" | "unverified" | "step_limit";

/** A model call that failed in a way the fallback chain understands. */
export class LlmError extends Error {
  constructor(readonly kind: FailKind, detail: string, readonly status?: number) {
    super(`${kind}: ${sanitizeError(detail)}`);
  }
}
