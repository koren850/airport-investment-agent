import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CASES } from "../../evals/cases.js";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { parseRepeat, runCases, writeResults, type Env, type Row } from "../../evals/run.js";
import { forTag, judgeScoresOf } from "../../evals/summarise.js";
import { airportTools, buildSystemPrompt } from "../../src/core/index.js";
import { LlmError, type LlmProvider } from "../../src/core/llm/provider.js";
import { nodeStore } from "../../src/cli/nodeStore.js";

describe("eval runner", () => {
  it("waits on a 429 and asks the same model again", async () => {
    let calls = 0;
    const provider: LlmProvider = {
      name: "fake",
      model: "fake-1",
      async complete() {
        if (++calls === 1) throw new LlmError("rate_limit", "slow down", 429);
        const text = "hello from the same model";
        return { message: { role: "assistant", content: text }, text, toolCalls: [], finish: "stop", usage: { inputTokens: 3, outputTokens: 2 } };
      },
    };
    const env: Env = { model: "fake", waitMs: 0, deps: { providers: [provider], tools: airportTools(), data: nodeStore(join(import.meta.dirname, "../../data/serving.sqlite")), system: buildSystemPrompt() } };
    const [row] = await runCases(env, [CASES.find((c) => c.id === "sm-5")!]);
    expect(calls).toBe(2);
    expect(row).toMatchObject({ answeredBy: "fake:fake-1", pass: true, tokens: 5 });
  });

  it("keeps asking the next case after a 429 that never cleared (the provider is not left resting)", async () => {
    let calls = 0;
    const provider: LlmProvider = {
      name: "fake", model: "fake-1",
      async complete() {
        if (++calls <= 5) throw new LlmError("rate_limit", "slow down", 429); // case 1: first try + MAX_WAITS retries
        const text = "ok";
        return { message: { role: "assistant", content: text }, text, toolCalls: [], finish: "stop", usage: { inputTokens: 1, outputTokens: 1 } };
      },
    };
    const env: Env = { model: "fake", waitMs: 0, deps: { providers: [provider], tools: airportTools(), data: nodeStore(join(import.meta.dirname, "../../data/serving.sqlite")), system: buildSystemPrompt() } };
    const [first, second] = await runCases(env, [CASES.find((c) => c.id === "sm-5")!, CASES.find((c) => c.id === "sm-5")!]);
    expect(first!.answeredBy).toBe("none");
    expect(second!.answeredBy).toBe("fake:fake-1");
    expect(calls).toBe(6);
  });
});

describe("repeat and results files", () => {
  it("validates --repeat", () => {
    expect(parseRepeat("3")).toBe(3);
    expect(parseRepeat(undefined)).toBe(1);
    for (const bad of ["0", "-1", "1.5", "abc", ""]) expect(() => parseRepeat(bad)).toThrow("--repeat");
  });
  const mk = (id: string, answeredBy: string): Row => ({ id, tags: [], model: "b", answeredBy, pass: true, checks: {}, failures: [], turns: ["q"], reply: "r", toolCalls: [], steps: 1, tokens: 1, latencyMs: 1 });
  it("keeps old rows only from the same prompt and the same answering model", () => {
    const out = mkdtempSync(join(tmpdir(), "wr-"));
    writeResults(out, "b", "core", [mk("c1", "groq:x")]);
    writeResults(out, "b", "redteam", [mk("r1", "groq:x")]);
    expect(JSON.parse(readFileSync(join(out, "b.json"), "utf8")).rows.map((r: Row) => r.id)).toEqual(["c1", "r1"]);
    writeResults(out, "b", "redteam", [mk("r2", "groq:y")]); // another model answered: the old rows are not mixed in
    expect(JSON.parse(readFileSync(join(out, "b.json"), "utf8")).rows.map((r: Row) => r.id)).toEqual(["r2"]);
  });
  it("keeps an outage row (answeredBy none) of an earlier run", () => {
    const out = mkdtempSync(join(tmpdir(), "wr-"));
    writeResults(out, "b", "core", [mk("c1", "none")]);
    writeResults(out, "b", "redteam", [mk("r1", "groq:x")]);
    expect(JSON.parse(readFileSync(join(out, "b.json"), "utf8")).rows.map((r: Row) => r.id)).toEqual(["c1", "r1"]);
  });
  it("returns the merged rows, and judge scores come only from rows the judge has read", () => {
    const out = mkdtempSync(join(tmpdir(), "wr-"));
    const judged: Row = { ...mk("c1", "groq:x"), tags: ["compare8"], judge: { total: 9, pass: true, refused: false, acceptedFalsePremise: false, evidence: { refused: "", acceptedFalsePremise: "" } } };
    writeResults(out, "b", "compare8", [judged]);
    const merged = writeResults(out, "b", "compare8", [{ ...mk("c1", "groq:x"), tags: ["compare8"] }]); // rerun, no new score
    expect(merged.map((r) => r.id)).toEqual(["c1"]);
    expect(judgeScoresOf(merged)).toEqual({});
    expect(judgeScoresOf([judged])).toEqual({ c1: 9 });
    expect(forTag([...merged, mk("x", "groq:x")], "compare8")).toHaveLength(1);
  });
  it("writes to a new file when the old one is corrupt", () => {
    const out = mkdtempSync(join(tmpdir(), "wr-"));
    writeFileSync(join(out, "b.json"), "{ not json");
    writeResults(out, "b", "core", [mk("c1", "groq:x")]);
    expect(readFileSync(join(out, "b.json"), "utf8")).toBe("{ not json");
    expect(readdirSync(out).filter((f) => /^b-\d+\.json$/.test(f))).toHaveLength(1);
  });
});
