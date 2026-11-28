// TODO SATURDAY (only after gemini + openaiCompat work): try providers in order (PROVIDER_CHAIN=gemini,groq,openrouter).
// On 429 / 5xx / timeout, retry the CURRENT user turn on the next provider (research/03 §4).
// Catch: each provider session keeps its own native transcript, so a mid-conversation switch needs a neutral
// transcript ({role, text} + tool calls/results per turn) replayed into a fresh session. Tool results are
// deterministic (snapshot data), so replaying them is safe.
// Talking point: "free tiers rate-limit; the demo must not die on a 429".

import type { LlmProvider, LlmSession, ToolSpec, Usage } from "./provider.js";

export class FallbackProvider implements LlmProvider {
  readonly name: string;

  constructor(private chain: LlmProvider[]) {
    this.name = `fallback(${chain.map((p) => p.name).join(" > ")})`;
  }

  startSession(_opts: { system: string; tools: ToolSpec[] }): LlmSession {
    void this.chain;
    throw new Error("TODO Saturday: FallbackProvider.startSession");
  }

  async extractJson(_opts: { system: string; input: string; schema: Record<string, unknown> }): Promise<{ json: unknown; usage: Usage }> {
    throw new Error("TODO Saturday: FallbackProvider.extractJson");
  }
}
