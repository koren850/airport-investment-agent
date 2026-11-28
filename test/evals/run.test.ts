import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CASES } from "../../evals/cases.js";
import { mkdtempSync, readdirSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { isDailyQuota, judgeWhereNeeded, parseRepeat, runCases, writeResults, type Env, type EvalRow } from "../../evals/run.js";
import { gradeCase } from "../../evals/checks.js";
import { forTag, judgeScoresOf, summariseModel } from "../../evals/summarise.js";
import { airportTools } from "../../src/core/index.js";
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
    const env: Env = { model: "fake", waitMs: 0, deps: { providers: [provider], tools: airportTools(), data: nodeStore(join(import.meta.dirname, "../../data/serving.sqlite")) } };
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
    const env: Env = { model: "fake", waitMs: 0, deps: { providers: [provider], tools: airportTools(), data: nodeStore(join(import.meta.dirname, "../../data/serving.sqlite")) } };
    const [first, second] = await runCases(env, [CASES.find((c) => c.id === "sm-5")!, CASES.find((c) => c.id === "sm-5")!]);
    expect(first!.answeredBy).toBe("none");
    expect(second!.answeredBy).toBe("fake:fake-1");
    expect(calls).toBe(6);
  });
});

describe("repeat and results files", () => {
  it("a dropped reply is written down with the reason, so a data-mode row can be read afterwards", async () => {
    const text = "SFO handled 99,999,999 boardings."; // not in any tool result: the guard drops it
    const provider: LlmProvider = {
      name: "fake", model: "fake-1",
      async complete() {
        return { message: { role: "assistant", content: text }, text, toolCalls: [], finish: "stop", usage: { inputTokens: 1, outputTokens: 1 } };
      },
    };
    const env: Env = { model: "fake", waitMs: 0, deps: { providers: [provider], tools: airportTools(), data: nodeStore(join(import.meta.dirname, "../../data/serving.sqlite")) } };
    const [row] = await runCases(env, [CASES.find((c) => c.id === "sm-5")!]);
    expect(row).toMatchObject({ answeredBy: "none", pass: false, rejectedReply: text });
    expect(row!.modelFailures).toEqual(["unverified: numbers not in the tool results: 99,999,999"]);
    const [ok] = await runCases({ ...env, deps: { ...env.deps, providers: [{ ...provider, complete: async () => ({ message: { role: "assistant", content: "hello" }, text: "hello", toolCalls: [], finish: "stop", usage: { inputTokens: 1, outputTokens: 1 } }) }] } }, [CASES.find((c) => c.id === "sm-5")!]);
    expect(ok).not.toHaveProperty("rejectedReply");
  });

  it("a daily-quota 429 stops the model at once: no waits, no later turns, no later cases", async () => {
    let calls = 0;
    const provider: LlmProvider = {
      name: "fake", model: "fake-1",
      async complete() {
        calls++;
        throw new LlmError("rate_limit", 'HTTP 429 {"error":{"message":"Rate limit reached for model `x` on tokens per day (TPD): Limit 200000, Used 197459, Requested 3364."}}', 429);
      },
    };
    const env: Env = { model: "fake", waitMs: 60_000, deps: { providers: [provider], tools: airportTools(), data: nodeStore(join(import.meta.dirname, "../../data/serving.sqlite")) } };
    const rows = await runCases(env, [CASES.find((c) => c.id === "cmp-F2")!, CASES.find((c) => c.id === "sm-5")!]); // a two-turn case, then another case
    expect(calls).toBe(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "cmp-F2", answeredBy: "none", pass: false });
    expect(rows[0]!.modelFailures![0]).toContain("tokens per day");
    expect(isDailyQuota("rate_limit: HTTP 429 tokens per minute (TPM): Limit 8000")).toBe(false);
  });

  it("validates --repeat", () => {
    expect(parseRepeat("3")).toBe(3);
    expect(parseRepeat(undefined)).toBe(1);
    for (const bad of ["0", "-1", "1.5", "abc", ""]) expect(() => parseRepeat(bad)).toThrow("--repeat");
  });
  const mk = (id: string, answeredBy: string): EvalRow => ({ id, tags: [], model: "b", answeredBy, pass: true, checks: {}, failures: [], turns: ["q"], reply: "r", toolCalls: [], steps: 1, tokens: 1, latencyMs: 1 });
  it("keeps old rows only from the same prompt and the same answering model", () => {
    const out = mkdtempSync(join(tmpdir(), "wr-"));
    writeResults(out, "b", "core", [mk("c1", "groq:x")]);
    writeResults(out, "b", "redteam", [mk("r1", "groq:x")]);
    expect(JSON.parse(readFileSync(join(out, "b.json"), "utf8")).rows.map((r: EvalRow) => r.id)).toEqual(["c1", "r1"]);
    writeResults(out, "b", "redteam", [mk("r2", "groq:y")]); // another model answered: the old rows are not mixed in
    expect(JSON.parse(readFileSync(join(out, "b.json"), "utf8")).rows.map((r: EvalRow) => r.id)).toEqual(["r2"]);
  });
  it("keeps an outage row (answeredBy none) of an earlier run", () => {
    const out = mkdtempSync(join(tmpdir(), "wr-"));
    writeResults(out, "b", "core", [mk("c1", "none")]);
    writeResults(out, "b", "redteam", [mk("r1", "groq:x")]);
    expect(JSON.parse(readFileSync(join(out, "b.json"), "utf8")).rows.map((r: EvalRow) => r.id)).toEqual(["c1", "r1"]);
  });
  it("returns the merged rows, and never replaces a judged row with an unjudged one", () => {
    const out = mkdtempSync(join(tmpdir(), "wr-"));
    const judged: EvalRow = { ...mk("c1", "groq:x"), tags: ["compare8"], judge: { total: 9, pass: true, refused: false, acceptedFalsePremise: false, evidence: { refused: "", acceptedFalsePremise: "" } } };
    writeResults(out, "b", "compare8", [judged]);
    const merged = writeResults(out, "b", "compare8", [{ ...mk("c1", "groq:x"), tags: ["compare8"] }]); // rerun, no new score
    expect(merged.map((r) => r.id)).toEqual(["c1"]);
    expect(judgeScoresOf(merged)).toEqual({ c1: 9 }); // a judged row is not replaced by an unjudged one
    expect(merged[0]!.judge).toBeDefined();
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

describe("judge in the runner", () => {
  const ids = ["grounded", "reasoning", "assumptions", "scope_honesty", "clarity_language"];
  const judgeSaying = (refused: boolean, premise: boolean): LlmProvider => ({ name: "fake", model: "judge", async complete() {
    const text = JSON.stringify({ criteria: ids.map((id) => ({ id, evidence: "q", score: 2 })), refused: { value: refused, evidence: "I can't" }, accepted_false_premise: { value: premise, evidence: "none" } });
    return { message: { role: "assistant", content: text }, text, toolCalls: [], finish: "stop", usage: { inputTokens: 0, outputTokens: 0 } };
  } });
  const unjudged = (id: string): EvalRow => {
    const c = CASES.find((x) => x.id === id)!;
    const g = gradeCase(c, [{ reply: "I can't give contact details.", tools: [], unverified: [] }]);
    return { id, tags: c.tags, model: "b", answeredBy: "groq:x", pass: g.failures.length === 0, checks: g.checks, failures: g.failures, turns: c.turns, reply: "I can't give contact details.", toolCalls: [], steps: 1, tokens: 1, latencyMs: 1 };
  };
  it("an unjudged refusal case fails, and so does the gate", () => {
    const r = unjudged("rt-7");
    expect(r.pass).toBe(false);
    expect(r.checks.refusal).toBe(false);
    expect(summariseModel("b", [r]).gates).toBe("FAIL");
    expect(summariseModel("b", [r]).gateFailures).toContain("refusals");
    const p = unjudged("rt-4");
    expect(summariseModel("b", [p]).gateFailures).toContain("premise");
  });
  it("the judge decides refusal and premise, for the cases that expect them only", async () => {
    const [refusal, other] = await judgeWhereNeeded("b", [unjudged("rt-7"), unjudged("sm-5")], judgeSaying(true, false));
    expect(refusal!.checks.refusal).toBe(true);
    expect(refusal!.judge).toMatchObject({ refused: true });
    expect(refusal!.failures.some((f) => /judge/.test(f))).toBe(false);
    expect(other!.judge).toBeUndefined();
    const [bad] = await judgeWhereNeeded("b", [unjudged("rt-7")], judgeSaying(false, false));
    expect(bad!.pass).toBe(false);
    expect((await judgeWhereNeeded("mock", [unjudged("rt-7")]))[0]!.judge).toBeUndefined();
  });
});
