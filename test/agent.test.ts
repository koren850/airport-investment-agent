import { describe, expect, it } from "vitest";
import { runScenario } from "../src/evals/run.js";
import { SCENARIOS } from "../src/evals/scenarios.js";
import { createAirportAgent } from "../src/agent/index.js";
import { findAirports } from "../src/tools/lookupAirport.js";
import { MockProvider } from "../src/llm/mock.js";
import type { LlmProvider, LlmSession, Turn } from "../src/llm/provider.js";

const mock = new MockProvider();

describe("eval scenarios (mock model)", () => {
  for (const sc of SCENARIOS) {
    it(sc.name, async () => {
      const r = await runScenario(mock, sc);
      expect(r.failures).toEqual([]);
    });
  }
});

// A scripted "model": shows the code guards hold even when the model misbehaves.
function scriptedProvider(turns: Turn[]): LlmProvider {
  return {
    name: "scripted",
    startSession(): LlmSession {
      let i = 0;
      const next = async () => turns[Math.min(i++, turns.length - 1)]!;
      return { sendUser: next, sendToolResults: next };
    },
    extractJson: async () => ({ json: {}, usage: { inputTokens: 0, outputTokens: 0 } }),
  };
}
const toolTurn = (name: string, input: unknown): Turn => ({
  text: "", stop: "tool_calls", toolCalls: [{ id: name, name, input }], usage: { inputTokens: 0, outputTokens: 0 },
});
const doneTurn: Turn = { text: "ok", stop: "done", toolCalls: [], usage: { inputTokens: 0, outputTokens: 0 } };

describe("agent loop guards", () => {
  it("invalid tool input is rejected by the schema, not executed", async () => {
    const { agent } = createAirportAgent(scriptedProvider([toolTurn("lookup_airport", { query: "" }), doneTurn]));
    await agent.createSession("v").handle("hi");
    const e = agent.audit.forSession("v")[0]!;
    expect(e.outcome).toBe("error");
    expect(e.detail).toBe("invalid input");
  });

  it("unknown tool name is an error result, not a crash", async () => {
    const { agent } = createAirportAgent(scriptedProvider([toolTurn("drop_tables", {}), doneTurn]));
    const r = await agent.createSession("u").handle("hi");
    expect(r.toolCalls).toEqual([{ name: "drop_tables", outcome: "error" }]);
  });

  it("step limit stops a looping model", async () => {
    const { agent } = createAirportAgent(scriptedProvider([toolTurn("lookup_airport", { query: "SFO" })]));
    const r = await agent.createSession("loop").handle("hi");
    expect(r.steps).toBe(8);
    expect(r.stoppedBy).toBe("step_limit");
  });
});

describe("data access", () => {
  it("finds airports by code and by city (snapshot or fixture)", () => {
    expect(findAirports("ANC")[0]?.name).toMatch(/Anchorage/);
    expect(findAirports("Santa Ana")[0]?.iata).toBe("SNA");
    expect(findAirports("BOS")[0]?.hub).toBe("L");
  });
});
