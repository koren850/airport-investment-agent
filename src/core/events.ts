// What ask() reports while it works. The CLI prints these for --trace; the Worker keeps them for the trace on the page
// and turns some into the progress lines the page shows while it waits (progress.ts).
// The answer text is never an event: it is only returned after the number guard has checked it.
import type { Usage } from "./llm/provider.js";

/**
 * One thing that happened during a turn. `provider` is the company that serves the model ("gemini"), `model` the model id:
 * together they name one model of the chain. `ms` is how long that step took.
 */
export type AgentEvent =
  | { type: "step"; provider: string; finish: string; usage: Usage; ms: number }
  // rows: how many airports score_airports returned. codes: the airports the result is about, read from the result, never from the input.
  | { type: "tool"; name: string; input: unknown; outcome: "ok" | "error"; ms: number; rows?: number | undefined; codes?: string[] }
  | { type: "results"; provider: string } // the tool results of a step went back to the model: it now writes the answer (or asks for more)
  | { type: "guard"; provider: string; unverified: string[]; blocked: boolean }
  | { type: "skip"; provider: string; model: string } // the model is resting after a 429
  | { type: "retry"; provider: string; model: string; after: string } // the same model is asked once more after a 5xx
  // One per model tried: how it ended ("ok" or the failure kind), how long it took, how many tokens it used.
  | { type: "attempt"; provider: string; model: string; outcome: string; detail?: string; ms: number; tokens: number };
