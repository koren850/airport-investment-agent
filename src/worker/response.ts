import { detectLang, fixedReply, type AgentEvent, type AskResult, type Lang } from "../core/index.js";

// What /api/ask sends back: the answer plus everything the page draws from (never from the model's words).
export interface Source {
  source: string;
  url?: string;
  dataThrough?: string;
  caveat?: string;
}
interface Attempt {
  model: string;
  ms: number;
  tokens: number;
  outcome: string;
} // no provider error detail: that stays in the server log

export function buildResponse(message: string, r: AskResult, events: AgentEvent[]) {
  const attempts: Attempt[] = events.flatMap((e) =>
    e.type === "attempt"
      ? [{ model: `${e.provider}:${e.model}`, ms: e.ms, tokens: e.tokens, outcome: e.outcome }]
      : e.type === "skip"
        ? [{ model: `${e.provider}:${e.model}`, ms: 0, tokens: 0, outcome: "resting" }]
        : [],
  );
  const results = r.toolResults.map((t) => t.result);
  const assumptions = [...new Set(results.flatMap((x) => (x.assumptions as string[] | undefined) ?? []))];
  const sources = new Map<string, Source>();
  for (const s of results.flatMap((x) => (x.sources as Source[] | undefined) ?? [])) sources.set(s.url ?? s.source, s);
  return {
    reply: r.reply,
    lang: detectLang(message) satisfies Lang,
    model: r.provider,
    attempts,
    toolResults: r.toolResults, // full rows included
    assumptions,
    sources: [...sources.values()],
    steps: r.steps,
    finish: r.finish,
    stoppedBy: r.stoppedBy,
    usage: r.usage,
    latencyMs: r.latencyMs,
  };
}

/** ask() should not throw, but a bug must not become a 500 with no body: answer 200 with the fixed error line in the user's language. */
export async function buildSafeResponse(message: string, events: AgentEvent[], run: () => Promise<AskResult>) {
  const t0 = Date.now();
  try {
    return buildResponse(message, await run(), events);
  } catch (err) {
    console.error("ask failed:", err);
    const failed: AskResult = {
      reply: fixedReply("error", detectLang(message)),
      provider: "none",
      attempts: [],
      steps: 0,
      toolCalls: [],
      toolResults: [],
      usage: { inputTokens: 0, outputTokens: 0 },
      finish: "error",
      latencyMs: Date.now() - t0,
    };
    return buildResponse(message, failed, events); // `events` still holds the attempts made before the failure
  }
}
