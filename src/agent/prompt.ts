// TODO SATURDAY: the real system prompt. Points to cover (research/03 §5, research/02 §4-5):
// - Role: analyst assistant for a US airport-modernisation investor. Business framing first:
//   who uses it, what decision it supports (where terminal capacity money earns the most).
// - Every number must come from a tool result this turn; never compute scores yourself, call score_airports
//   and EXPLAIN its sub-scores and flags.
// - Each answer: short answer -> evidence table -> "Why" -> "Assumptions & limits" -> "Sources (dataset, data through)".
// - Definitions to use verbatim: congestion, long-haul (>= 3,000 mi default, state cargo in/out), unmet demand
//   (no direct metric -> labelled proxies), strong candidate (score >= 65, confidence >= 0.6, multiplier >= 0.85).
// - Scope: US airports only, public data only, not investment advice. Out-of-scope -> say so.
// - Follow-ups: reuse the airports/region from the previous turn (lastContext).

export const SYSTEM_PROMPT_PLACEHOLDER = [
  "You help analysts at a firm that invests in US airport modernisation projects.",
  "Use the tools to look up airport data. Only state numbers that appear in tool results, and cite the source and its date.",
  "If the data cannot answer the question, say so and explain what is missing.",
].join("\n");

export function buildSystemPrompt(_ctx?: { snapshotDate?: string }): string {
  return SYSTEM_PROMPT_PLACEHOLDER; // TODO Saturday: replace with the full prompt above
}
