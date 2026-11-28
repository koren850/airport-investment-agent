import type { LlmProvider, LlmSession, ToolCall, ToolResult, ToolSpec, Turn } from "./provider.js";

// Deterministic, rule-based stand-in for an LLM. It lets the whole pipeline
// (tool loop, audit, evals, HTTP API) run and be tested offline and for free.
// It is NOT smart: it maps keywords to tool calls. Real behaviour comes from a real model.
// TODO Saturday: add a rule per new tool (e.g. "long haul" -> get_route_mix, "compare" -> compare_airports).

let callSeq = 0;
const call = (name: string, input: unknown): ToolCall => ({ id: `mock_${++callSeq}`, name, input });
const zero = { inputTokens: 0, outputTokens: 0 };
const done = (text: string): Turn => ({ text, toolCalls: [], stop: "done", usage: zero });
const tools = (...toolCalls: ToolCall[]): Turn => ({ text: "", toolCalls, stop: "tool_calls", usage: zero });

const STOP = new Set(["THE", "AND", "FOR", "WHAT", "HOW", "WHY", "LA", "US", "USA", "SFO?"]);

export class MockProvider implements LlmProvider {
  readonly name = "mock";

  startSession(opts: { system: string; tools: ToolSpec[] }): LlmSession {
    return new MockSession(new Set(opts.tools.map((t) => t.name)));
  }

  async extractJson(_opts: { system: string; input: string; schema: Record<string, unknown> }) {
    return { json: {}, usage: zero };
  }
}

class MockSession implements LlmSession {
  constructor(private available: Set<string>) {}

  async sendUser(text: string): Promise<Turn> {
    if (!this.available.has("lookup_airport")) return done("I can only answer airport questions. (mock model)");
    // 3-letter upper-case words are treated as IATA codes; otherwise a known city/airport word.
    const codes = [...new Set(text.match(/\b[A-Z]{3}\b/g) ?? [])].filter((c) => !STOP.has(c));
    if (codes.length) return tools(...codes.map((c) => call("lookup_airport", { query: c })));
    const name = text.match(/\b(Anchorage|Boston|Santa Ana|San Francisco|Los Angeles|Providence|Manchester|Portland|Burlington|Hartford)\b/i)?.[0];
    if (name) return tools(call("lookup_airport", { query: name }));
    if (/airport/i.test(text)) return done("Which airport? Give me an IATA code (e.g. SFO) or a city. (mock model)");
    return done("I answer questions about US airports and airport investment. (mock model)");
  }

  async sendToolResults(results: ToolResult[]): Promise<Turn> {
    const parts: string[] = [];
    for (const r of results) {
      if (r.isError) {
        parts.push(`Sorry, I could not look that up (${r.output}).`);
        continue;
      }
      const out = safeJson(r.output) as { matches?: { iata: string; name: string; state: string; hub: string; enpl_2025: number }[] } | undefined;
      const a = out?.matches?.[0];
      parts.push(a ? `${a.iata} is ${a.name} (${a.state}), FAA hub ${a.hub ?? "n/a"}, ${a.enpl_2025 ?? "n/a"} enplanements in CY2025. Source: FAA CY2025 enplanements.` : `Result: ${r.output}`);
    }
    return done(parts.join("\n"));
  }
}

function safeJson(s: string): unknown {
  try {
    return JSON.parse(s);
  } catch {
    return undefined;
  }
}
