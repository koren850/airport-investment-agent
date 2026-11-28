// What ask() reports while it works. The CLI prints these for --trace; the Worker ignores them.
// The answer text is never an event: it is only returned after the whole turn is finished.
import type { Usage } from "./llm/provider.js";

export type AgentEvent =
  | { type: "attempt"; provider: string }
  | { type: "step"; provider: string; finish: string; usage: Usage; ms: number }
  | { type: "tool"; name: string; input: unknown; outcome: "ok" | "error"; ms: number }
  | { type: "fallback"; from: string; reason: string };
