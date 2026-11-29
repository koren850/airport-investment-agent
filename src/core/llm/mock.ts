// MockProvider: the offline model behind MODEL_CHAIN=mock, which is also the chain when MODEL_CHAIN is not set.

import type { LlmProvider, Message, ToolCall, ModelTurn } from "./provider.js";

// A rule-based stand-in for a model. The whole pipeline (tool loop, audit, evals) runs offline and free.
// It is not smart: it maps keywords to tool calls. Real behaviour comes from a real model.

let callSeq = 0;
const zero = { inputTokens: 0, outputTokens: 0 };
/** A text turn: the mock's final answer. */
const done = (text: string): ModelTurn => ({
  message: { role: "assistant", content: text },
  text,
  toolCalls: [],
  finish: "stop",
  usage: zero,
});
/** A turn that asks for tool calls, with the assistant message in the OpenAI shape a real provider returns. */
function tools(calls: { name: string; input: unknown }[]): ModelTurn {
  const toolCalls: ToolCall[] = calls.map((c) => ({ id: `mock_${++callSeq}`, ...c }));
  const tool_calls = toolCalls.map((c) => ({ id: c.id, type: "function", function: { name: c.name, arguments: JSON.stringify(c.input) } }));
  return { message: { role: "assistant", content: null, tool_calls }, text: "", toolCalls, finish: "tool_calls", usage: zero };
}

const NOT_CODES = new Set(["THE", "AND", "FOR", "WHAT", "HOW", "WHY", "USA"]);
const CITY = /\b(Anchorage|Boston|Santa Ana|San Francisco|Los Angeles|Providence|Manchester|Portland|Burlington|Hartford|London)\b/i;

/**
 * The mock model. After tool results it puts each result into one sentence. Otherwise it reads the last message: one lookup_airport call
 * per 3-letter code, else one for a city it knows or for "LA", else a fixed text. It reports no tokens.
 */
export class MockProvider implements LlmProvider {
  readonly name = "mock";
  readonly model = "mock";

  async complete({ messages }: { messages: Message[] }): Promise<ModelTurn> {
    const last = messages.at(-1);
    if (last?.role === "tool") return summarise(messages);
    const text = String(last?.content ?? "");
    const codes = [...new Set(text.match(/\b[A-Z]{3}\b/g) ?? [])].filter((c) => !NOT_CODES.has(c));
    if (codes.length) return tools(codes.map((c) => ({ name: "lookup_airport", input: { query: c } })));
    const city = text.match(CITY)?.[0];
    if (city) return tools([{ name: "lookup_airport", input: { query: city } }]);
    if (/\bLA\b/.test(text)) return tools([{ name: "lookup_airport", input: { query: "LA" } }]);
    if (/airport/i.test(text)) return done("Which airport? Give me an IATA code (e.g. SFO) or a city. (mock model)");
    return done("I answer questions about US airports and airport investment. (mock model)");
  }
}

// The tool messages after the last assistant message are the results to put into words.
function summarise(messages: Message[]): ModelTurn {
  const lastAssistant = messages.map((m) => m.role).lastIndexOf("assistant");
  const parts = messages.slice(lastAssistant + 1).map((m) => {
    const out = String(m.content ?? "");
    if (out.startsWith("Error:") || out.startsWith("Invalid input:") || out.startsWith("Unknown tool:"))
      return `Sorry, I could not look that up (${out}).`;
    const a = (safeJson(out) as { matches?: { iata: string; name: string; state: string; hub: string; enpl_2025: number }[] } | undefined)
      ?.matches?.[0];
    return a
      ? `${a.iata} is ${a.name} (${a.state}), FAA hub ${a.hub ?? "n/a"}, ${a.enpl_2025 ?? "n/a"} enplanements in CY2025. Source: FAA CY2025 enplanements.`
      : `Result: ${out}`;
  });
  return done(parts.join("\n"));
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}
