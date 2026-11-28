import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { runCases, type Env } from "../../evals/run.js";
import { casesByTag } from "../../evals/cases.js";
import { ask, AuditLog, airportTools, buildSystemPrompt, type AskDeps } from "../../src/core/index.js";
import { MockProvider } from "../../src/core/llm/mock.js";
import { LlmError, type LlmProvider, type Turn } from "../../src/core/llm/provider.js";
import { GUARD_MODE, MAX_STEPS } from "../../src/limits.js";
import { nodeStore } from "../../src/cli/nodeStore.js";

const data = nodeStore(join(import.meta.dirname, "../../data/serving.sqlite"));
const baseDeps = (providers: LlmProvider[], audit?: AuditLog): AskDeps => ({ providers, tools: airportTools(), data, system: buildSystemPrompt(), audit });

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
function scripted(name: string, turns: (Turn | Error)[]): LlmProvider {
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
const toolTurn = (name: string, input: unknown): Turn => ({
  message: { role: "assistant", content: null }, text: "", finish: "tool_calls", toolCalls: [{ id: name, name, input }], usage: zero,
});
const textTurn = (text: string): Turn => ({ message: { role: "assistant", content: text }, text, finish: "stop", toolCalls: [], usage: zero });

describe("agent loop guards", () => {
  it("invalid tool input is rejected by the schema, not executed", async () => {
    const audit = new AuditLog();
    await ask(baseDeps([scripted("s", [toolTurn("lookup_airport", { query: "" }), textTurn("ok")])], audit), { message: "hi" });
    expect(audit.all()[0]).toMatchObject({ outcome: "error", detail: "invalid input" });
  });

  it("unknown tool name is an error result, not a crash", async () => {
    const r = await ask(baseDeps([scripted("s", [toolTurn("drop_tables", {}), textTurn("ok")])]), { message: "hi" });
    expect(r.toolCalls).toEqual([{ name: "drop_tables", outcome: "error" }]);
  });

  it("step limit stops a looping model", async () => {
    const r = await ask(baseDeps([scripted("s", [toolTurn("lookup_airport", { query: "SFO" })])]), { message: "hi" });
    expect(r.steps).toBe(MAX_STEPS);
    expect(r.stoppedBy).toBe("step_limit");
  });
});

describe("fallback chain", () => {
  it("restarts the turn on the next model when the first fails", async () => {
    const events: string[] = [];
    const chain = [scripted("first", [new LlmError("rate_limit", "429", 429)]), scripted("second", [textTurn("hello")])];
    const r = await ask(baseDeps(chain), { message: "hi" }, (e) => events.push(e.type));
    expect(r.reply).toBe("hello");
    expect(r.attempts).toEqual(["first", "second"]);
    expect(events.filter((t) => t === "attempt")).toHaveLength(2);
  });

  it("a truncated answer counts as a failure", async () => {
    const cut: Turn = { ...textTurn("half an ans"), finish: "length" };
    const r = await ask(baseDeps([scripted("a", [cut]), scripted("b", [textTurn("full answer")])]), { message: "hi" });
    expect(r.provider).toBe("b");
  });

  it("all models failing gives data mode, with the tool data already fetched", async () => {
    const chain = [scripted("a", [toolTurn("lookup_airport", { query: "SFO" }), new LlmError("server", "500", 500)]), scripted("b", [new LlmError("timeout", "20 s")])];
    const r = await ask(baseDeps(chain), { message: "hi" });
    expect(r.stoppedBy).toBe("data_mode");
    expect(r.reply).toContain("San Francisco");
  });

  it("a bug that is not an LlmError is not hidden by the fallback", async () => {
    await expect(ask(baseDeps([scripted("a", [new TypeError("bug")]), scripted("b", [textTurn("x")])]), { message: "hi" })).rejects.toThrow("bug");
  });
});

describe("guard default", () => {
  it("ask() blocks unverified numbers when deps.guardMode is not passed", async () => {
    expect(GUARD_MODE).toBe("block");
    const events: string[] = [];
    const lie = textTurn("SFO had 31,000,000 boardings.");
    const r = await ask({ providers: [scripted("s", [toolTurn("lookup_airport", { query: "SFO" }), lie])], tools: airportTools(), data }, { message: "hi" }, (e) => e.type === "guard" && events.push(`blocked=${e.blocked}`));
    expect(events).toEqual(["blocked=true"]);
    expect(r.stoppedBy).toBe("data_mode");
    expect(r.reply).not.toContain("31,000,000");
  });
});
