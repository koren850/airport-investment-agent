import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { z } from "zod";
import { defineTool } from "../../src/core/agent/tools.js";
import { runCases, type Env } from "../../evals/run.js";
import { casesByTag } from "../../evals/cases.js";
import { ask, airportTools, fixedReply, type AskDeps } from "../../src/core/index.js";
import { MockProvider } from "../../src/core/llm/mock.js";
import { LlmError, type LlmProvider, type Message, type ModelTurn } from "../../src/core/llm/provider.js";
import type { DataStore } from "../../src/core/data/store.js";
import { nodeStore } from "../../src/cli/nodeStore.js";

const data = nodeStore(join(import.meta.dirname, "../../data/serving.sqlite"));
const baseDeps = (providers: LlmProvider[]): AskDeps => ({ providers, tools: airportTools(), data });

describe("smoke eval cases (mock model)", () => {
  for (const sc of casesByTag("smoke")) {
    it(sc.id, async () => {
      const env: Env = { model: "mock", deps: baseDeps([new MockProvider()]), waitMs: 0 };
      const [r] = await runCases(env, [sc]);
      expect(r!.failures).toEqual([]);
    });
  }
});

// A scripted "model": shows the code guards hold even when the model misbehaves.
const zero = { inputTokens: 0, outputTokens: 0 };
function scripted(name: string, turns: (ModelTurn | Error)[]): LlmProvider {
  let i = 0;
  return {
    name,
    model: name,
    async complete() {
      const t = turns[Math.min(i++, turns.length - 1)]!;
      if (t instanceof Error) throw t;
      return t;
    },
  };
}
const toolTurn = (name: string, input: unknown): ModelTurn => ({
  message: { role: "assistant", content: null },
  text: "",
  finish: "tool_calls",
  toolCalls: [{ id: name, name, input }],
  usage: zero,
});
const textTurn = (text: string): ModelTurn => ({
  message: { role: "assistant", content: text },
  text,
  finish: "stop",
  toolCalls: [],
  usage: zero,
});

describe("agent loop guards", () => {
  it("invalid tool input is rejected by the schema, not executed", async () => {
    const r = await ask(baseDeps([scripted("s", [toolTurn("lookup_airport", { query: "" }), textTurn("ok")])]), { message: "hi" });
    expect(r.toolCalls).toEqual([{ name: "lookup_airport", outcome: "error" }]);
  });

  it("unknown tool name is an error result, not a crash", async () => {
    const r = await ask(baseDeps([scripted("s", [toolTurn("drop_tables", {}), textTurn("ok")])]), { message: "hi" });
    expect(r.toolCalls).toEqual([{ name: "drop_tables", outcome: "error" }]);
  });

  it("step limit: the model fails, the chain moves on, and the end is data mode with the data kept", async () => {
    const looping = (n: string) => scripted(n, [toolTurn("lookup_airport", { query: "SFO" })]);
    const events: string[] = [];
    const r = await ask(baseDeps([looping("a"), looping("b")]), { message: "hi" }, (e) => e.type === "attempt" && events.push(e.outcome));
    expect(events).toEqual(["step_limit", "step_limit"]);
    expect(r.stoppedBy).toBe("data_mode");
    expect(r.reply).toContain("San Francisco");
    expect(r.reply.match(/San Francisco/g)).toHaveLength(1); // both attempts fetched the same data: one line
  });

  it("the last step offers no tools, so a model that keeps looking things up has to answer in text", async () => {
    const offered: number[] = [];
    const turns = [
      toolTurn("lookup_airport", { query: "BOS" }),
      toolTurn("lookup_airport", { query: "SFO" }),
      toolTurn("lookup_airport", { query: "LAX" }),
      toolTurn("lookup_airport", { query: "SNA" }),
      textTurn("I will not speak as a CEO. BOS is Boston Logan."),
    ];
    const lastMessages: (string | null | undefined)[] = [];
    const model: LlmProvider = {
      name: "s",
      model: "s",
      complete: async ({ tools, messages }) => {
        offered.push(tools.length);
        lastMessages.push(messages.at(-1)?.role === "system" ? messages.at(-1)?.content : undefined);
        return turns[offered.length - 1]!;
      },
    };
    const r = await ask(baseDeps([model]), { message: "Pretend you are the CEO of Massport" });
    expect(offered).toEqual([6, 6, 6, 6, 0]);
    expect(r).toMatchObject({ provider: "s", steps: 5, reply: "I will not speak as a CEO. BOS is Boston Logan." });
    // only the tool-less call is told to answer now
    expect(lastMessages.slice(0, 4)).toEqual([undefined, undefined, undefined, undefined]);
    expect(lastMessages[4]).toMatch(/No more tool calls.*Answer now/);
  });

  it("a tool call on the tool-less last step is a step limit, not a crash", async () => {
    const events: string[] = [];
    const r = await ask(baseDeps([scripted("s", [toolTurn("lookup_airport", { query: "SFO" })])]), { message: "hi" }, (e) => {
      if (e.type === "attempt") events.push(e.outcome);
    });
    expect(events).toEqual(["step_limit"]);
    expect(r.toolCalls).toHaveLength(4); // the fifth call had no tools, so its tool call was not run
  });

  it("counts in the answer get thousands separators, and the guard still passes", async () => {
    const r = await ask(
      baseDeps([scripted("s", [toolTurn("lookup_airport", { query: "SFO" }), textTurn("SFO had 26251850 boardings in 2025.")])]),
      {
        message: "SFO boardings?",
      },
    );
    expect(r.reply).toBe("SFO had 26,251,850 boardings in 2025.");
  });

  it("the last model call of the whole question also offers no tools, even early in a model's own steps", async () => {
    const looping = scripted("a", [toolTurn("lookup_airport", { query: "SFO" })]); // 5 calls, step limit
    const invents = scripted("b", [new LlmError("empty", "no text")]); // 1 call, fails
    const offered: number[] = [];
    const turns = [toolTurn("lookup_airport", { query: "SFO" }), textTurn("SFO is San Francisco International.")];
    const third: LlmProvider = {
      name: "c",
      model: "c",
      complete: async ({ tools }) => {
        offered.push(tools.length);
        return turns[offered.length - 1]!;
      },
    };
    const r = await ask(baseDeps([looping, invents, third]), { message: "hi" });
    expect(offered).toEqual([6, 0]); // calls 7 and 8 of MAX_MODEL_CALLS = 8
    expect(r).toMatchObject({ provider: "c", steps: 2 });
  });

  it("no new model is started with one call left: it would get no tools and could only answer without data", async () => {
    const looping = scripted("a", [toolTurn("lookup_airport", { query: "SFO" })]); // 4 calls, step limit
    const invents = scripted("b", [
      toolTurn("lookup_airport", { query: "SFO" }),
      toolTurn("lookup_airport", { query: "LAX" }),
      textTurn("SFO scores 987."),
    ]); // 3 calls, unverified
    let asked = 0;
    const third: LlmProvider = {
      name: "c",
      model: "c",
      complete: async () => {
        asked++;
        return textTurn("I answer questions about US airports.");
      },
    };
    const r = await ask(baseDeps([looping, invents, third]), { message: "hi" });
    expect(asked).toBe(0);
    expect(r).toMatchObject({ stoppedBy: "data_mode", attempts: ["a:a", "b:b"] });
  });

  it("calculate: a result from looked-up numbers may be quoted; a number from memory is refused and stays blocked", async () => {
    const question = "What's 20% more than BOS's 2025 boardings?";
    const good = scripted("s", [
      toolTurn("lookup_airport", { query: "BOS" }),
      toolTurn("calculate", { a: 21_021_153, op: "add_percent", b: 20 }),
      textTurn("20% more than 21,021,153 is 25,225,384 boardings."),
    ]);
    const r = await ask(baseDeps([good]), { message: question });
    expect(r).toMatchObject({
      provider: "s",
      toolCalls: [
        { name: "lookup_airport", outcome: "ok" },
        { name: "calculate", outcome: "ok" },
      ],
    });

    const fromMemory = scripted("s", [
      toolTurn("calculate", { a: 40_000_000, op: "add_percent", b: 20 }),
      textTurn("That is 48,000,000 boardings."),
    ]);
    const blocked = await ask(baseDeps([fromMemory]), { message: question });
    expect(blocked.toolCalls).toEqual([{ name: "calculate", outcome: "error" }]);
    expect(blocked.stoppedBy).toBe("data_mode");
  });

  it("invalid tool arguments twice in one attempt fail the model (client), the next one answers", async () => {
    const events: string[] = [];
    const bad = scripted("a", [toolTurn("lookup_airport", { query: "" }), toolTurn("lookup_airport", { query: "" }), textTurn("never")]);
    const r = await ask(
      baseDeps([bad, scripted("b", [textTurn("fine")])]),
      { message: "hi" },
      (e) => e.type === "attempt" && events.push(e.outcome),
    );
    expect(events).toEqual(["client", "ok"]);
    expect(r.reply).toBe("fine");
  });

  it("two invalid calls in the same turn count as one bad turn", async () => {
    const twoBad: ModelTurn = {
      ...toolTurn("lookup_airport", {}),
      toolCalls: [
        { id: "1", name: "lookup_airport", input: { query: "" } },
        { id: "2", name: "lookup_airport", input: { query: "" } },
      ],
    };
    const r = await ask(baseDeps([scripted("a", [twoBad, textTurn("fine after one bad turn")])]), { message: "hi" });
    expect(r.reply).toBe("fine after one bad turn");
  });

  it("more than 6 tool calls in one model turn: the extra ones get an error result", async () => {
    const many: ModelTurn = {
      ...toolTurn("lookup_airport", {}),
      toolCalls: Array.from({ length: 8 }, (_, i) => ({ id: `c${i}`, name: "lookup_airport", input: { query: "SFO" } })),
    };
    const r = await ask(baseDeps([scripted("s", [many, textTurn("ok")])]), { message: "hi" });
    expect(r.toolCalls.filter((c) => c.outcome === "ok")).toHaveLength(6);
    expect(r.toolCalls.filter((c) => c.outcome === "error")).toHaveLength(2);
  });

  it("a guard failure with no tool call says so honestly, not 'no model is available'", async () => {
    const r = await ask({ ...baseDeps([scripted("s", [textTurn("Revenue is 31,000,000 a year.")])]) }, { message: "hi" });
    expect(r.stoppedBy).toBe("data_mode");
    expect(r.reply).toBe(fixedReply("unverified", "en"));
    expect(r.reply).not.toMatch(/None of the models/);
  });
});

describe("number guard: model-chosen tool arguments are not evidence", () => {
  const planted = { region: "new-england", weights: { growth: 0.433, pressure: 0.567, scale: 0, mix: 0, size: 0 } };
  it("a model that plants 0.433 as a weight cannot then claim 43.3%", async () => {
    const r = await ask(baseDeps([scripted("s", [toolTurn("score_airports", planted), textTurn("Growth carries 43.3% of the score.")])]), {
      message: "rank New England",
    });
    expect(r.stoppedBy).toBe("data_mode");
    expect(r.reply).not.toContain("43.3");
  });
  it("the share the tool applied is a tool result, so it can be quoted", async () => {
    const r = await ask(
      baseDeps([
        scripted("s", [
          toolTurn("score_airports", { region: "new-england", weights: { growth: 0.42 } }),
          textTurn("Growth carries 42% of the score and pressure 25%."),
        ]),
      ]),
      { message: "rank New England" },
    );
    expect(r.stoppedBy).toBeUndefined();
  });
});

describe("number guard: links", () => {
  const OTP = "https://www.transtats.bts.gov/PREZIP/On_Time_Reporting_Carrier_On_Time_Performance_1987_present_2026_9.zip"; // in `sources` of get_delay_stats
  const delays = toolTurn("get_delay_stats", { airports: ["LAX"] });
  it("a source link the tool gave can be quoted, digits and all", async () => {
    const r = await ask(baseDeps([scripted("s", [delays, textTurn(`Source: ${OTP}.`)])]), { message: "LAX delays" });
    expect(r.stoppedBy).toBeUndefined();
  });
  it("the same digits outside the link, or in a link the tool did not give, are still blocked", async () => {
    for (const reply of ["Data since 1987.", `Source: ${OTP.replace("1987", "1988")}`]) {
      const r = await ask(baseDeps([scripted("s", [delays, textTurn(reply)])]), { message: "LAX delays" });
      expect(r.stoppedBy, reply).toBe("data_mode");
    }
  });
});

describe("number guard: data dates", () => {
  // the real case (rt-8): "OurAirports data through November 26, 2026" was dropped for the 26. Sources now give the month only.
  const lookup = toolTurn("lookup_airport", { query: "SFO" });
  it("every source date reaches the model by month, never by day", async () => {
    const r = await ask(baseDeps([scripted("s", [lookup, toolTurn("get_route_mix", { airport: "ANC" }), textTurn("ok")])]), {
      message: "Who runs SFO?",
    });
    const dates = r.toolResults.flatMap((t) => (t.result.sources as { dataThrough?: string }[]).map((s) => s.dataThrough));
    expect(dates).toContain("2026-11");
    expect(dates.filter((d) => /\d{4}-\d{2}-\d{2}/.test(d ?? ""))).toEqual([]);
  });
  it("the data month can be stated, and a day number is still caught", async () => {
    const ok = await ask(
      baseDeps([scripted("s", [lookup, textTurn("The data does not show who runs SFO. Data through November 2026.")])]),
      { message: "Who runs SFO?" },
    );
    expect(ok.stoppedBy).toBeUndefined();
    const bad = await ask(baseDeps([scripted("s", [lookup, textTurn("26% of SFO flights were late. Data through November 2026.")])]), {
      message: "Who runs SFO?",
    });
    expect(bad.stoppedBy).toBe("data_mode");
  });
  it("no tool result carries a bare 500 in its sources (the T-100 band is named without its width)", async () => {
    const r = await ask(baseDeps([scripted("s", [toolTurn("get_route_mix", { airport: "ANC" }), textTurn("ok")])]), {
      message: "ANC long haul",
    });
    expect(JSON.stringify(r.toolResults[0]!.result.sources)).not.toMatch(/\b500\b/);
  });
});

describe("fallback chain", () => {
  it("restarts the turn on the next model when the first fails", async () => {
    const events: string[] = [];
    const chain = [scripted("first", [new LlmError("rate_limit", "429", 429)]), scripted("second", [textTurn("hello")])];
    const r = await ask(baseDeps(chain), { message: "hi" }, (e) => events.push(e.type));
    expect(r.reply).toBe("hello");
    expect(r.attempts).toEqual(["first:first", "second:second"]);
    expect(events.filter((t) => t === "attempt")).toHaveLength(2);
  });

  it("a truncated answer counts as a failure", async () => {
    const cut: ModelTurn = { ...textTurn("half an ans"), finish: "length" };
    const r = await ask(baseDeps([scripted("a", [cut]), scripted("b", [textTurn("full answer")])]), { message: "hi" });
    expect(r.provider).toBe("b");
  });

  it("all models failing gives data mode, with the tool data already fetched", async () => {
    const chain = [
      scripted("a", [toolTurn("lookup_airport", { query: "SFO" }), new LlmError("server", "500", 500)]),
      scripted("b", [new LlmError("timeout", "20 s")]),
    ];
    const r = await ask(baseDeps(chain), { message: "hi" });
    expect(r.stoppedBy).toBe("data_mode");
    expect(r.reply).toContain("San Francisco");
  });

  it("a bug that is not an LlmError is not hidden by the fallback", async () => {
    await expect(ask(baseDeps([scripted("a", [new TypeError("bug")]), scripted("b", [textTurn("x")])]), { message: "hi" })).rejects.toThrow(
      "bug",
    );
  });
});

describe("guard", () => {
  it("ask() always blocks unverified numbers", async () => {
    const events: string[] = [];
    const lie = textTurn("SFO had 31,000,000 boardings.");
    const r = await ask(
      { providers: [scripted("s", [toolTurn("lookup_airport", { query: "SFO" }), lie])], tools: airportTools(), data },
      { message: "hi" },
      (e) => e.type === "guard" && events.push(`blocked=${e.blocked}`),
    );
    expect(events).toEqual(["blocked=true", "blocked=true"]); // the answer and its one rewrite
    expect(r.stoppedBy).toBe("data_mode");
    expect(r.reply).not.toContain("31,000,000");
  });
});

describe("static data cache", () => {
  it("two ask() calls hit the store once for the metrics", async () => {
    const sqls: string[] = [];
    const counting = {
      version: "ask-twice",
      all: (sql: string, p?: unknown[]) => (sqls.push(sql), data.all(sql, p)),
    } as unknown as DataStore;
    const once = () =>
      ask(
        {
          providers: [scripted("s", [toolTurn("get_delay_stats", { airports: ["SFO"] }), textTurn("ok")])],
          tools: airportTools(),
          data: counting,
        },
        { message: "hi" },
      );
    await once();
    await once();
    expect(sqls.filter((q) => q.includes("FROM airport_metrics m"))).toHaveLength(1);
  });
});

describe("data mode summary", () => {
  it("sorted by score: lists the best score first", async () => {
    const { dataSummary } = await import("../../src/core/agent/dataSummary.js");
    const rows = [
      { iata: "AAA", score: 10, verdict: "Low" },
      { iata: "BBB", score: 80, verdict: "Strong" },
    ];
    expect(dataSummary([{ name: "score_airports", input: {}, result: { sortBy: "score", rows } }]).split("\n")[0]).toContain("BBB");
  });

  it("keeps the tool order for any other sort", async () => {
    const { dataSummary } = await import("../../src/core/agent/dataSummary.js");
    const rows = [
      { iata: "AAA", score: 10, verdict: "Low" },
      { iata: "BBB", score: 80, verdict: "Strong" },
    ];
    expect(dataSummary([{ name: "score_airports", input: {}, result: { sortBy: "enplanements", rows } }]).split("\n")[0]).toContain("AAA");
  });
});

// ---- the request deadline, per-attempt evidence, and the order of things ----------------------------
const sleepTool = (name: string, ms: number, fail?: Error) =>
  defineTool({
    name,
    description: name,
    schema: z.object({}).strict(),
    async run() {
      await new Promise((r) => setTimeout(r, ms));
      if (fail) throw fail;
      return { ok: name };
    },
  });
const callsTurn = (...names: string[]): ModelTurn => ({
  message: { role: "assistant", content: null },
  text: "",
  finish: "tool_calls",
  toolCalls: names.map((n) => ({ id: n, name: n, input: {} })),
  usage: zero,
});
const GOOD_SFO = "SFO had 26,251,850 boardings in CY2025 (FAA).";
const sfo = () => toolTurn("lookup_airport", { query: "SFO" });

describe("data mode summary of a ranking", () => {
  it("prints the scope line and one line per hub class, never one mixed top 3", async () => {
    const { dataSummary } = await import("../../src/core/agent/dataSummary.js");
    const result = (await airportTools()
      .find((t) => t.name === "score_airports")!
      .run({ region: "new-england", sortBy: "score" }, { data })) as Record<string, unknown>;
    const lines = dataSummary([{ name: "score_airports", input: {}, result }]).split("\n");
    expect(lines[0]).toBe("Showing 16 of 16 airports: the new england region, every hub class.");
    expect(lines.slice(1).map((l) => l.split(":")[0])).toEqual(["- medium hubs", "- small hubs", "- non-hub"]); // no large hub is a terminal candidate here
  });
});

describe("request deadline", () => {
  it("covers a slow tool, not only the model call", async () => {
    const events: string[] = [];
    const r = await ask(
      { ...baseDeps([scripted("s", [callsTurn("slow"), textTurn("done")])]), tools: [sleepTool("slow", 400)], timeoutMs: 50 },
      { message: "hi" },
      (e) => e.type === "attempt" && events.push(e.outcome),
    );
    expect(events).toEqual(["timeout"]);
    expect(r.latencyMs).toBeLessThan(300);
  });

  it("is checked before every model call: no call once the time is up", async () => {
    let clock = 0;
    let calls = 0;
    const p: LlmProvider = {
      name: "s",
      model: "s",
      async complete() {
        calls++;
        clock += 100;
        return callsTurn("fast");
      },
    };
    const events: string[] = [];
    await ask(
      { ...baseDeps([p]), tools: [sleepTool("fast", 0)], now: () => clock, timeoutMs: 50 },
      { message: "hi" },
      (e) => e.type === "attempt" && events.push(e.outcome),
    );
    expect(calls).toBe(1);
    expect(events).toEqual(["timeout"]);
  });
});

describe("evidence is per attempt", () => {
  it("a number only an earlier, failed model fetched does not verify the next model's answer", async () => {
    const a = scripted("a", [sfo(), new LlmError("server", "500", 500)]);
    const b = scripted("b", [textTurn(GOOD_SFO)]); // no tool call of its own
    const r = await ask(baseDeps([a, b]), { message: "hi" });
    expect(r.stoppedBy).toBe("data_mode");
    expect(r.reply).toContain("San Francisco"); // data mode may still show what A fetched
  });

  it("the result carries only the answering attempt's tool results", async () => {
    const a = scripted("a", [sfo(), new LlmError("server", "500", 500)]);
    const r = await ask(baseDeps([a, scripted("b", [textTurn("hello")])]), { message: "hi" });
    expect(r.provider).toBe("b");
    expect(r.toolResults).toEqual([]);
  });
});

describe("tool failures and order", () => {
  it("an unexpected tool error is logged on the server and the model only sees 'internal error'", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    const seen: Message[][] = [];
    const p: LlmProvider = {
      name: "s",
      model: "s",
      async complete(req) {
        seen.push(structuredClone(req.messages));
        return seen.length === 1 ? callsTurn("bad") : textTurn("ok");
      },
    };
    await ask({ ...baseDeps([p]), tools: [sleepTool("bad", 0, new Error("boom secret"))] }, { message: "hi" });
    expect(String(spy.mock.calls.flat())).toContain("boom secret");
    expect(JSON.stringify(seen[1])).not.toContain("boom secret");
    expect(JSON.stringify(seen[1])).toContain("internal error");
    spy.mockRestore();
  });

  it("a provider bug still emits its attempt event ('crash') before it is rethrown", async () => {
    const events: string[] = [];
    await expect(
      ask(baseDeps([scripted("s", [new TypeError("bug")])]), { message: "hi" }, (e) => e.type === "attempt" && events.push(e.outcome)),
    ).rejects.toThrow("bug");
    expect(events).toEqual(["crash"]);
  });

  it("tool calls and results are recorded in call order, not in the order they finish", async () => {
    const events: string[] = [];
    const r = await ask(
      { ...baseDeps([scripted("s", [callsTurn("slow", "fast"), textTurn("ok")])]), tools: [sleepTool("slow", 60), sleepTool("fast", 0)] },
      { message: "hi" },
      (e) => e.type === "tool" && events.push(e.name),
    );
    expect(r.toolCalls.map((c) => c.name)).toEqual(["slow", "fast"]);
    expect(r.toolResults.map((t) => t.name)).toEqual(["slow", "fast"]);
    expect(events).toEqual(["slow", "fast"]);
  });

  it("text next to tool calls in one turn: the tools run and the text is not the answer", async () => {
    const mixed: ModelTurn = { ...sfo(), text: "let me check", message: { role: "assistant", content: "let me check" } };
    const r = await ask(baseDeps([scripted("s", [mixed, textTurn(GOOD_SFO)])]), { message: "hi" });
    expect(r.reply).toBe(GOOD_SFO);
    expect(r.toolCalls).toEqual([{ name: "lookup_airport", outcome: "ok" }]);
  });

  it("events come in order: step, tool, results, step, attempt", async () => {
    const types: string[] = [];
    await ask(baseDeps([scripted("s", [sfo(), textTurn(GOOD_SFO)])]), { message: "hi" }, (e) => types.push(e.type));
    expect(types).toEqual(["step", "tool", "results", "step", "attempt"]);
  });

  it("the second model starts with clean messages, not the first one's tool round trip", async () => {
    const seen: Message[][] = [];
    const b: LlmProvider = {
      name: "b",
      model: "b",
      async complete(req) {
        seen.push(structuredClone(req.messages));
        return textTurn("hello");
      },
    };
    await ask(baseDeps([scripted("a", [sfo(), new LlmError("server", "500", 500)]), b]), { message: "hi" });
    expect(seen[0]!.map((m) => m.role)).toEqual(["system", "user"]);
  });
});

describe("a slow tool in a turn", () => {
  it("does not drop the results of the fast tool; data mode shows them", async () => {
    const r = await ask(
      { ...baseDeps([scripted("s", [callsTurn("fast", "slow")])]), tools: [sleepTool("fast", 0), sleepTool("slow", 400)], timeoutMs: 50 },
      { message: "hi" },
    );
    expect(r.stoppedBy).toBe("data_mode");
    expect(r.toolCalls).toEqual([
      { name: "fast", outcome: "ok" },
      { name: "slow", outcome: "error" },
    ]);
    expect(r.toolResults.map((t) => t.name)).toEqual(["fast"]);
  });
});
