import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { ask, airportTools, type AgentEvent } from "../../src/core/index.js";
import type { LlmProvider, Message, ModelTurn } from "../../src/core/llm/provider.js";
import { nodeStore } from "../../src/cli/nodeStore.js";
import { buildResponse, buildSafeResponse } from "../../src/worker/response.js";

const data = nodeStore(join(import.meta.dirname, "../../data/serving.sqlite"));
const zero = { inputTokens: 0, outputTokens: 0 };

// First call: ask for the New England ranking. Second call: answer once the tool result is in.
let seenByModel = "";
const model: LlmProvider = {
  name: "scripted",
  model: "scripted",
  async complete({ messages }: { messages: Message[] }): Promise<ModelTurn> {
    const last = messages.at(-1)!;
    if (last.role === "tool") {
      seenByModel = String(last.content);
      return { message: { role: "assistant", content: "done" }, text: "done", finish: "stop", toolCalls: [], usage: zero };
    }
    return {
      message: { role: "assistant", content: null },
      text: "",
      finish: "tool_calls",
      toolCalls: [{ id: "1", name: "score_airports", input: { region: "new-england" } }],
      usage: zero,
    };
  },
};

describe("buildResponse", () => {
  it("keeps the full rows, assumptions and sources for the page, while the model never sees `full`", async () => {
    const events: AgentEvent[] = [];
    const r = await ask({ providers: [model], tools: airportTools(), data }, { message: "New England?" }, (e) => events.push(e));
    const out = buildResponse("New England?", r, events);

    expect(seenByModel).not.toContain('"full"');
    const rows = (out.toolResults[0]!.result.full as { rows: { iata: string; verdict: string }[] }).rows;
    expect(rows.length).toBeGreaterThan(0);
    expect(rows[0]).toHaveProperty("verdict");
    expect(out.assumptions.length).toBeGreaterThan(0);
    expect(out.sources.length).toBeGreaterThan(0);
    // every downloaded dataset has its link; the table this project computes has none (it used to borrow the FAA forecast's link)
    expect(out.sources.filter((s) => !s.url).map((s) => s.source)).toEqual([expect.stringContaining("Scoring inputs")]);
    expect(out.sources.some((s) => s.url?.includes("taf.faa.gov"))).toBe(true);
    expect(out.attempts).toEqual([expect.objectContaining({ model: "scripted:scripted", outcome: "ok" })]);
    expect(out).toMatchObject({ reply: "done", model: "scripted", lang: "en" });
  });

  it("reports the language of the question", async () => {
    const r = await ask({ providers: [model], tools: [], data }, { message: "שלום" });
    expect(buildResponse("שלום", r, []).lang).toBe("he");
  });
});

describe("buildSafeResponse", () => {
  it("when ask() throws: the fixed error line in the user's language, with the attempts so far", async () => {
    const events: AgentEvent[] = [{ type: "attempt", provider: "A", model: "A", outcome: "server", ms: 5, tokens: 0 }];
    const he = await buildSafeResponse("שלום", events, async () => {
      throw new Error("bug");
    });
    expect(he.reply).toContain("משהו השתבש");
    expect(he.lang).toBe("he");
    expect(he.attempts).toMatchObject([{ model: "A:A", outcome: "server" }]);
    expect(
      (
        await buildSafeResponse("hello", [], async () => {
          throw new Error("bug");
        })
      ).reply,
    ).toContain("Something went wrong");
  });
});

describe("attempts sent to the client", () => {
  it("carry model, outcome, ms and tokens only: the provider's error detail stays on the server", () => {
    const r = {
      reply: "x",
      provider: "groq",
      toolResults: [],
      toolCalls: [],
      steps: 1,
      usage: zero,
      finish: "stop",
      latencyMs: 5,
      attempts: ["gemini", "groq"],
    } as unknown as Parameters<typeof buildResponse>[1];
    const events: AgentEvent[] = [
      { type: "attempt", provider: "gemini", model: "m1", outcome: "error", detail: "401 key AIza... invalid", ms: 12, tokens: 0 },
      { type: "attempt", provider: "groq", model: "m2", outcome: "ok", ms: 30, tokens: 99 },
    ] as AgentEvent[];
    const out = buildResponse("hi", r, events);
    expect(out.attempts).toEqual([
      { model: "gemini:m1", outcome: "error", ms: 12, tokens: 0 },
      { model: "groq:m2", outcome: "ok", ms: 30, tokens: 99 },
    ]);
    expect(JSON.stringify(out)).not.toContain("AIza");
  });
});
