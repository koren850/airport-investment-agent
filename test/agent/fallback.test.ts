import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import { ask, airportTools, type AskDeps } from "../../src/core/index.js";
import type { AgentEvent } from "../../src/core/events.js";
import { clearResting } from "../../src/core/agent/fallback.js";
import { LlmError, type LlmProvider, type Turn } from "../../src/core/llm/provider.js";
import { nodeStore } from "../../src/cli/nodeStore.js";

const data = nodeStore(join(import.meta.dirname, "../../data/serving.sqlite"));
const zero = { inputTokens: 0, outputTokens: 0 };
const toolTurn: Turn = { message: { role: "assistant", content: null }, text: "", finish: "tool_calls", toolCalls: [{ id: "t", name: "lookup_airport", input: { query: "SFO" } }], usage: zero };
const text = (t: string): Turn => ({ message: { role: "assistant", content: t }, text: t, finish: "stop", toolCalls: [], usage: { inputTokens: 10, outputTokens: 5 } });

/** A fake model that plays its script and counts its calls. */
function fake(name: string, script: (Turn | Error)[], delayMs = 0) {
  const p = {
    name, model: name, calls: 0,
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
  const result = ask({ providers: chain, tools: airportTools(), data, guardMode: "block", ...extra }, { message }, (e) => events.push(e));
  return result.then((r) => ({ r, events, attempts: events.filter((e) => e.type === "attempt") }));
}

beforeEach(clearResting);

describe("fallback: 429", () => {
  it("429 on A -> B answers, and the trace shows both attempts", async () => {
    const { r, attempts } = await run([fake("A", [rateLimit()]), fake("B", [text("hello")])]);
    expect(r.reply).toBe("hello");
    expect(r.provider).toBe("B");
    expect(attempts).toMatchObject([{ provider: "A", outcome: "rate_limit" }, { provider: "B", outcome: "ok", tokens: 15 }]);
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

describe("fallback: every model resting", () => {
  const restBoth = async (a: ReturnType<typeof fake>, b: ReturnType<typeof fake>, clockRef: { t: number }) => {
    await run([a], { now: () => clockRef.t }); // A rests until +60 s
    clockRef.t += 10_000;
    await run([a, b], { now: () => clockRef.t }); // A still resting, B answers 429: rests until +70 s
  };

  it("tries the one whose rest ends first when that is within 5 s", async () => {
    const clock = { t: 1_000_000 };
    const a = fake("A", [rateLimit(), text("A is back")]);
    await restBoth(a, fake("B", [rateLimit()]), clock);
    clock.t = 1_056_000; // A rests until 1_060_000
    const { r, attempts } = await run([a, fake("B", [rateLimit()])], { now: () => clock.t });
    expect(attempts).toMatchObject([{ provider: "A", outcome: "ok" }]);
    expect(r.reply).toBe("A is back");
  });

  it("if the soonest rest is longer than 5 s: no attempt, skip events, the no-model reply", async () => {
    const clock = { t: 1_000_000 };
    const a = fake("A", [rateLimit(), text("A is back")]);
    await restBoth(a, fake("B", [rateLimit()]), clock);
    clock.t += 10_000;
    const { r, events, attempts } = await run([a, fake("B", [text("x")])], { now: () => clock.t });
    expect(attempts).toHaveLength(0);
    expect(events.filter((e) => e.type === "skip")).toHaveLength(2);
    expect(r.reply).toContain("No model is available");
  });
});

describe("fallback: number guard", () => {
  it("guard fail on A -> B answers, A is not retried", async () => {
    const a = fake("A", [toolTurn, text(FABRICATED)]);
    const { r, attempts, events } = await run([a, fake("B", [toolTurn, text(GOOD)])]);
    expect(r.reply).toBe(GOOD);
    expect(a.calls).toBe(2); // tool call + the bad answer, nothing more
    expect(attempts).toMatchObject([{ provider: "A", outcome: "unverified" }, { provider: "B", outcome: "ok" }]);
    expect(events.find((e) => e.type === "guard")).toMatchObject({ unverified: ["31,000,000"], blocked: true });
  });

  it("warn mode reports the number and lets the answer through", async () => {
    const { r, events } = await run([fake("A", [toolTurn, text(FABRICATED)])], { guardMode: "warn" });
    expect(r.reply).toBe(FABRICATED);
    expect(events.find((e) => e.type === "guard")).toMatchObject({ blocked: false });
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

  it("a model that is too slow for the request time counts as a timeout", async () => {
    const { r, attempts } = await run([fake("slow", [text("late")], 200), fake("B", [text("ok")])], { timeoutMs: 30 });
    expect(attempts[0]).toMatchObject({ provider: "slow", outcome: "timeout" });
    expect(r.stoppedBy).toBe("data_mode"); // the time is gone, so B is not tried
  });

  it("at most 8 model calls per question, over all models", async () => {
    const loop = (n: string) => fake(n, [toolTurn, toolTurn, toolTurn, new LlmError("server", "500", 500)]);
    const chain = [loop("A"), loop("B"), loop("C")];
    const { r } = await run(chain);
    expect(chain.map((p) => p.calls)).toEqual([4, 4, 0]);
    expect(r.stoppedBy).toBe("data_mode");
  });
});
