// Provider-neutral LLM interface.
// The agent code only talks to this interface, so the model vendor can be swapped
// (Claude, Gemini, OpenAI, a mock for tests) without touching the agent logic.
// Each provider keeps the conversation in its OWN native format inside the session,
// because some details (e.g. thinking blocks) must be sent back exactly as received.

export interface ToolSpec {
  name: string;
  description: string;
  inputSchema: Record<string, unknown>; // JSON Schema
}

export interface ToolCall {
  id: string;
  name: string;
  input: unknown; // untrusted: always validate before use
}

export interface ToolResult {
  id: string; // matches ToolCall.id
  output: string;
  isError?: boolean;
}

export type StopKind = "done" | "tool_calls" | "refused" | "max_tokens";

export interface Usage {
  inputTokens: number;
  outputTokens: number;
}

export interface Turn {
  text: string;
  toolCalls: ToolCall[];
  stop: StopKind;
  usage: Usage;
}

export interface LlmSession {
  sendUser(text: string): Promise<Turn>;
  sendToolResults(results: ToolResult[]): Promise<Turn>;
}

export interface LlmProvider {
  readonly name: string;
  startSession(opts: { system: string; tools: ToolSpec[] }): LlmSession;
  /** One-shot structured extraction: returns JSON matching the schema (caller still validates). */
  extractJson(opts: { system: string; input: string; schema: Record<string, unknown> }): Promise<{ json: unknown; usage: Usage }>;
}
