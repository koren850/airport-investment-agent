import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { ask, airportTools, type AskDeps } from "../../src/core/index.js";
import type { AgentEvent } from "../../src/core/events.js";
import { clearResting } from "../../src/core/agent/fallback.js";
import { LlmError, type LlmProvider, type ModelTurn } from "../../src/core/llm/provider.js";
import { nodeStore } from "../../src/cli/nodeStore.js";

const data = nodeStore(join(import.meta.dirname, "../../data/serving.sqlite"));
const zero = { inputTokens: 0, outputTokens: 0 };
const toolTurn: ModelTurn = {
  message: { role: "assistant", content: null },
  text: "",
  finish: "tool_calls",
  toolCalls: [{ id: "t", name: "lookup_airport", input: { query: "SFO" } }],
  usage: zero,
};
const text = (t: string): ModelTurn => ({
  message: { role: "assistant", content: t },
  text: t,
  finish: "stop",
  toolCalls: [],
  usage: { inputTokens: 10, outputTokens: 5 },
});

/** A fake model that plays its script and counts its calls. */
function fake(name: string, script: (ModelTurn | Error)[], delayMs = 0) {
  const p = {
    name,
    model: name,
    calls: 0,
    async complete() {
      const t = script[Math.min(p.calls++, script.length - 1)]!;
      if (delayMs) await new Promise((r) => setTimeout(r, delayMs));
      if (t instanceof Error) throw t;
      return t;
    },
  };
  return p;
}

const GOOD = "SFO had 26,251,850 boardings in CY2025 (FAA).";
const FABRICATED = "SFO had 31,000,000 boardings in CY2025.";
const rateLimit = () => new LlmError("rate_limit", "429", 429);

function run(chain: LlmProvider[], extra: Partial<AskDeps> = {}, message = "hi") {
  const events: AgentEvent[] = [];
  const result = ask({ providers: chain, tools: airportTools(), data, ...extra }, { message }, (e) => events.push(e));
  return result.then((r) => ({ r, events, attempts: events.filter((e) => e.type === "attempt") }));
}

beforeEach(clearResting);

describe("fallback: 429", () => {
  it("429 on A -> B answers, and the trace shows both attempts", async () => {
    const { r, attempts } = await run([fake("A", [rateLimit()]), fake("B", [text("hello")])]);
    expect(r.reply).toBe("hello");
    expect(r.provider).toBe("B");
    expect(attempts).toMatchObject([
      { provider: "A", outcome: "rate_limit" },
      { provider: "B", outcome: "ok", tokens: 15 },
    ]);
  });

  it("A rests for 60 s after a 429, then is tried again", async () => {
    let clock = 1_000_000;
    const a = fake("A", [rateLimit(), text("A is back")]);
    const chain = [a, fake("B", [text("from B")])];
    await run(chain, { now: () => clock });
    clock += 59_000;
    const during = await run(chain, { now: () => clock });
    expect(during.r.reply).toBe("from B");
    expect(during.events.some((e) => e.type === "skip" && e.provider === "A")).toBe(true);
    expect(a.calls).toBe(1);
    clock += 2_000;
    expect((await run(chain, { now: () => clock })).r.reply).toBe("A is back");
  });
});

describe("fallback: same provider, two models", () => {
  it("a 429 on model a does not rest model c of the same provider", async () => {
    const a = { ...fake("gemini", [rateLimit()]), model: "gemini-3.8-flash" };
    const c = { ...fake("gemini", [text("c answers")]), model: "gemini-3.5-flash-lite" };
    const { r, attempts } = await run([a, c]);
    expect(r.reply).toBe("c answers");
    expect(attempts).toMatchObject([
      { provider: "gemini", model: "gemini-3.8-flash", outcome: "rate_limit" },
      { model: "gemini-3.5-flash-lite", outcome: "ok" },
    ]);
    expect(r.attempts).toEqual(["gemini:gemini-3.8-flash", "gemini:gemini-3.5-flash-lite"]);
  });
});

describe("fallback: every model resting", () => {
  it("all resting: no attempt, a skip event per model, the fixed no-model reply", async () => {
    const clock = { t: 1_000_000 };
    const a = fake("A", [rateLimit(), text("A is back")]);
    const b = fake("B", [rateLimit()]);
    await run([a], { now: () => clock.t }); // A rests until +60 s
    clock.t += 10_000;
    await run([a, b], { now: () => clock.t }); // B answers 429 and rests too
    clock.t += 10_000;
    const { r, events, attempts } = await run([a, b], { now: () => clock.t });
    expect(attempts).toHaveLength(0);
    expect(events.filter((e) => e.type === "skip")).toHaveLength(2);
    expect(r.reply).toContain("None of the models answered (A: resting after a rate limit; B: resting after a rate limit)");
    expect(r.reply).not.toMatch(/try again/i);
    expect(a.calls).toBe(1);
  });
});

describe("fallback: no model answered", () => {
  it("says which models were tried and how each ended, and shows the airport the question names", async () => {
    const chain = [fake("A", [rateLimit()]), fake("B", [new LlmError("auth", "401", 401)])];
    const { r } = await run(chain, {}, "How busy is SFO compared with THE rest?");
    expect(r.stoppedBy).toBe("data_mode");
    expect(r.reply).toContain("(A: rate limit; B: auth)");
    expect(r.reply).toContain("Looked up without a model:\n- SFO: San Francisco International Airport");
    expect(r.reply).toContain("26,251,850");
    expect(r.toolResults.map((t) => t.input)).toEqual([{ query: "SFO" }]); // "THE" is not an airport code: no name search
  });

  it("words in capitals are not airports, even when they are real IATA codes", async () => {
    const { r } = await run([fake("A", [rateLimit()])], {}, "THE airport AND USA SFO on a SUN, CAN ALL of FAA see it?");
    expect(r.toolResults.map((t) => t.input)).toEqual([{ query: "SFO" }]);
    clearResting();
    const dayton = await run([fake("A", [rateLimit()])], {}, "How busy is DAY?"); // Dayton, a small hub: not on the stop list
    expect(dayton.r.toolResults.map((t) => t.input)).toEqual([{ query: "DAY" }]);
  });

  it("more than 3 airports named: the first 3 are shown and the reply says there are more", async () => {
    const { r } = await run([fake("A", [rateLimit()])], {}, "compare JFK, LGA, EWR and BOS");
    expect(r.toolResults.map((t) => t.input)).toEqual([{ query: "JFK" }, { query: "LGA" }, { query: "EWR" }]);
    expect(r.reply).toMatch(/names more airports; these are the first 3\.$/);
    const three = await run([fake("B", [rateLimit()])], {}, "compare JFK, LGA and EWR");
    expect(three.r.reply).not.toMatch(/more airports/);
  });

  it("the lookups get a short grace past the deadline: the models may have used all of it", async () => {
    let clock = 1_000_000;
    const slow = { ...fake("A", [rateLimit()]), complete: async () => ((clock += 45_500), Promise.reject(rateLimit())) }; // 0.5 s past the 45 s
    const { r } = await run([slow], { now: () => clock }, "How busy is SFO?");
    expect(r.toolResults.map((t) => t.input)).toEqual([{ query: "SFO" }]);
  });

  it("past the deadline and its grace nothing is looked up", async () => {
    let clock = 1_000_000;
    const slow = { ...fake("A", [rateLimit()]), complete: async () => ((clock += 50_000), Promise.reject(rateLimit())) };
    const { r } = await run([slow], { now: () => clock }, "How busy is SFO?");
    expect(r.toolResults).toEqual([]);
    expect(r.reply).not.toContain("Looked up");
  });

  it("with no airport code in the question it says what it can answer, in the language of the question", async () => {
    const en = await run([fake("A", [rateLimit()])], {}, "hello");
    expect(en.r.reply).toMatch(/^None of the models answered \(A: rate limit\).*3-letter code/);
    expect(en.r.toolResults).toEqual([]);
    clearResting();
    const he = await run([fake("A", [rateLimit()])], {}, "מה שלומך היום");
    expect(he.r.reply).toMatch(/^אף מודל לא ענה \(A: rate limit\)/);
  });
});

describe("fallback: one retry on a 5xx", () => {
  const server = () => new LlmError("server", "503", 503);

  it("a 5xx is retried once on the same model, and the retry is in the trace", async () => {
    const a = fake("A", [server(), text("A after a retry")]);
    const b = fake("B", [text("from B")]);
    const { r, events, attempts } = await run([a, b]);
    expect(r.reply).toBe("A after a retry");
    expect([a.calls, b.calls]).toEqual([2, 0]);
    expect(events.filter((e) => e.type === "retry")).toMatchObject([{ provider: "A", after: "server" }]);
    expect(attempts).toMatchObject([{ provider: "A", outcome: "ok" }]);
  });

  it("a timeout is never retried: a times out, c times out, b still gets its calls", async () => {
    const timeout = () => new LlmError("timeout", "no answer in 20000 ms");
    const a = fake("A", [timeout(), text("never")]);
    const c = fake("C", [timeout(), text("never")]);
    const b = fake("B", [toolTurn, text(GOOD)]);
    const { r, events } = await run([a, c, b]);
    expect(r.reply).toBe(GOOD);
    expect([a.calls, c.calls, b.calls]).toEqual([1, 1, 2]);
    expect(events.some((e) => e.type === "retry")).toBe(false);
  });

  it("a retry that is the last call of the question gets no tools and the answer-now note", async () => {
    const seen: { tools: number; note: boolean }[] = [];
    const loop = fake("A", [toolTurn]); // 5 calls, step limit
    const script = [toolTurn, new LlmError("server", "503", 503), text(GOOD)]; // call 6, call 7 is the 5xx, its retry is call 8
    const b: LlmProvider = {
      name: "B",
      model: "B",
      complete: async ({ tools, messages }) => {
        seen.push({ tools: tools.length, note: /No more tool calls/.test(String(messages.at(-1)?.content)) });
        const t = script[seen.length - 1]!;
        if (t instanceof Error) throw t;
        return t;
      },
    };
    const { r } = await run([loop, b]);
    expect(seen).toEqual([
      { tools: 6, note: false },
      { tools: 6, note: false },
      { tools: 0, note: true },
    ]);
    expect(r.reply).toBe(GOOD);
  });

  it("a second 5xx moves on to the next model: one retry per attempt, not per call", async () => {
    const a = fake("A", [server(), toolTurn, server(), text("never")]);
    const b = fake("B", [text("from B")]);
    const { r, attempts } = await run([a, b]);
    expect(r.reply).toBe("from B");
    expect([a.calls, b.calls]).toEqual([3, 1]);
    expect(attempts).toMatchObject([
      { provider: "A", outcome: "server" },
      { provider: "B", outcome: "ok" },
    ]);
  });

  it("a 429 or a 4xx is not retried", async () => {
    const a = fake("A", [rateLimit(), text("never")]);
    const c = fake("C", [new LlmError("client", "400", 400), text("never")]);
    await run([a, c, fake("B", [text("from B")])]);
    expect([a.calls, c.calls]).toEqual([1, 1]);
  });
});

describe("fallback: number guard", () => {
  it("guard fail on A -> B answers, A is not retried", async () => {
    const a = fake("A", [toolTurn, text(FABRICATED)]);
    const { r, attempts, events } = await run([a, fake("B", [toolTurn, text(GOOD)])]);
    expect(r.reply).toBe(GOOD);
    expect(a.calls).toBe(2); // tool call + the bad answer, nothing more
    expect(attempts).toMatchObject([
      { provider: "A", outcome: "unverified" },
      { provider: "B", outcome: "ok" },
    ]);
    expect(events.find((e) => e.type === "guard")).toMatchObject({ unverified: ["31,000,000"], blocked: true });
  });

  it("the answer text is never an event", async () => {
    const { events } = await run([fake("A", [toolTurn, text(FABRICATED)]), fake("B", [toolTurn, text(GOOD)])]);
    expect(JSON.stringify(events)).not.toContain("31,000,000 boardings in CY2025.");
  });
});

describe("fallback: data mode", () => {
  it("both fail the guard -> fixed message plus the tool data, the unverified text is dropped", async () => {
    const { r, attempts } = await run([fake("A", [toolTurn, text(FABRICATED)]), fake("B", [toolTurn, text(FABRICATED)])]);
    expect(r.stoppedBy).toBe("data_mode");
    expect(r.reply).toContain("verified explanation");
    expect(r.reply).toContain("26,251,850");
    expect(r.reply).not.toContain("{"); // plain lines, no raw JSON
    expect(r.reply).not.toContain("31,000,000");
    expect(attempts).toHaveLength(2);
  });

  it("the fixed message is in the language of the question", async () => {
    const { r } = await run([fake("A", [toolTurn, text(FABRICATED)])], {}, "כמה נוסעים עלו ב-SFO");
    expect(r.reply).toContain("הסבר מאומת");
  });
});

describe("fallback: limits", () => {
  it("an empty answer goes to the next model", async () => {
    expect((await run([fake("A", [text("  ")]), fake("B", [text("ok")])])).r.provider).toBe("B");
  });

  it("the cooldown ends exactly at until: one ms before it still rests, at it the model is tried", async () => {
    let clock = 1_000_000;
    const a = fake("A", [rateLimit(), text("A is back")]);
    const chain = [a, fake("B", [text("from B")])];
    await run(chain, { now: () => clock });
    clock += 59_999;
    expect((await run(chain, { now: () => clock })).r.reply).toBe("from B");
    clock += 1;
    expect((await run(chain, { now: () => clock })).r.reply).toBe("A is back");
  });

  it("a model that is too slow for the request time counts as a timeout", async () => {
    const { r, attempts } = await run([fake("slow", [text("late")], 200), fake("B", [text("ok")])], { timeoutMs: 30 });
    expect(attempts[0]).toMatchObject({ provider: "slow", outcome: "timeout" });
    expect(r.stoppedBy).toBe("data_mode"); // the time is gone, so B is not tried
  });

  it("at most 8 model calls per question, over all models, retries included", async () => {
    const loop = (n: string) => fake(n, [toolTurn, toolTurn, toolTurn, new LlmError("server", "500", 500)]);
    const chain = [loop("A"), loop("B"), loop("C")];
    const { r } = await run(chain);
    expect(chain.map((p) => p.calls)).toEqual([5, 3, 0]); // A: 3 tool turns, a 500 and its retry; B: what is left of the 8
    expect(r.stoppedBy).toBe("data_mode");
  });
});
