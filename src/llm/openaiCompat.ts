// TODO SATURDAY: ONE OpenAI-compatible adapter (Chat Completions + tools) for Groq, OpenRouter and Gemini's
// compat endpoint. Build this FIRST: one adapter = three providers (research/03 §4). SDK: `openai` (installed, 7.65.0).
//
// Verified 26 Nov 2026:
// - Groq:       baseURL https://api.groq.com/openai/v1, key GROQ_API_KEY.
//               Tool use on all models; parallel tool calls on llama-3.3-70b-versatile, NOT on openai/gpt-oss-*.
//               Limits shown: gpt-oss 30 RPM / 1K RPD / 8K TPM -> keep tool outputs compact, cap history ~20 msgs.
// - OpenRouter: baseURL https://openrouter.ai/api/v1, key OPENROUTER_API_KEY. `:free` models: 20 RPM and only
//               50 requests/day under $10 credit. `openrouter/free` picks a RANDOM model per request: pin an id.
//               Emergency fallback only.
// - Gemini compat: baseURL https://generativelanguage.googleapis.com/v1beta/openai/ (function calling + streaming,
//               still "beta").
// Mapping: ToolSpec -> { type: "function", function: { name, description, parameters: inputSchema } };
//   assistant message with tool_calls must be pushed back before the { role: "tool", tool_call_id } results;
//   tool_calls[].function.arguments is a JSON STRING -> JSON.parse (may throw: return it as a tool error).

import type { LlmProvider, LlmSession, ToolSpec, Usage } from "./provider.js";

export interface OpenAiCompatOptions {
  name: string; // "groq" | "openrouter" | "gemini-compat"
  baseURL: string;
  apiKey: string | undefined;
  model: string;
}

export const PRESETS = {
  groq: { baseURL: "https://api.groq.com/openai/v1", keyEnv: "GROQ_API_KEY", model: "llama-3.3-70b-versatile" },
  openrouter: { baseURL: "https://openrouter.ai/api/v1", keyEnv: "OPENROUTER_API_KEY", model: "TODO-pin-a-free-tool-model:free" },
  "gemini-compat": { baseURL: "https://generativelanguage.googleapis.com/v1beta/openai/", keyEnv: "GEMINI_API_KEY", model: "gemini-3.6-flash" },
} as const;

export class OpenAiCompatProvider implements LlmProvider {
  readonly name: string;

  constructor(private opts: OpenAiCompatOptions) {
    this.name = `${opts.name}:${opts.model}`;
  }

  startSession(_opts: { system: string; tools: ToolSpec[] }): LlmSession {
    void this.opts;
    throw new Error("TODO Saturday: OpenAiCompatProvider.startSession");
  }

  async extractJson(_opts: { system: string; input: string; schema: Record<string, unknown> }): Promise<{ json: unknown; usage: Usage }> {
    throw new Error("TODO Saturday: OpenAiCompatProvider.extractJson (response_format json_schema)");
  }
}
