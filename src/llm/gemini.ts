// TODO SATURDAY: native Gemini adapter (primary provider). Spec + verified facts: research/03-stack-llm-ui.md §1, §4.
//
// Verified 26 Nov 2026 (docs moved from ai.google.dev to aistudio.google.com/docs):
// - SDK: `@google/genai` (installed, 3.6.1). `ai.models.generateContent({ model, contents, config: { tools:
//   [{ functionDeclarations }], systemInstruction } })` still exists; the docs now lead with the newer Interactions API.
//   Use `parametersJsonSchema` (plain JSON Schema from zod) instead of the OpenAPI-style `parameters`.
// - Free-tier models: gemini-3.6-flash (recommended), gemini-3.8-flash, gemini-3.5/3.1-flash-lite.
//   gemini-2.5-* is deprecated and re-routes on 1 Dec 2026: do NOT use it.
// - Free-tier RPM/RPD are not in the docs: read them at aistudio.google.com/rate-limit.
// - A free-tier key needs no billing account. Free-tier content may be used to train Google products (fine: public data).
// - Gemini 3 "thought signatures": push the model's `content` back into `contents` VERBATIM (don't rebuild parts),
//   then append the functionResponse parts. Losing the signature breaks multi-turn tool calling.
// - Keep the transcript in Gemini's native `Content[]` inside the session (same pattern as the starter's anthropic.ts).
// - Not yet run against the live API (no key in env). First thing Saturday: one round trip with a real key.

import type { LlmProvider, LlmSession, ToolSpec, Usage } from "./provider.js";

export class GeminiProvider implements LlmProvider {
  readonly name: string;

  constructor(private model = process.env.GEMINI_MODEL ?? "gemini-3.6-flash", private apiKey = process.env.GEMINI_API_KEY) {
    this.name = `gemini:${model}`;
  }

  startSession(_opts: { system: string; tools: ToolSpec[] }): LlmSession {
    void this.model;
    void this.apiKey;
    throw new Error("TODO Saturday: GeminiProvider.startSession");
  }

  async extractJson(_opts: { system: string; input: string; schema: Record<string, unknown> }): Promise<{ json: unknown; usage: Usage }> {
    throw new Error("TODO Saturday: GeminiProvider.extractJson (responseMimeType application/json + responseJsonSchema)");
  }
}
