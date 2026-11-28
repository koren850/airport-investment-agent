import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CASES } from "../../evals/cases.js";
import { mkdtempSync, readdirSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { judgeWhereNeeded, runCases, writeResults, type Env, type EvalRow } from "../../evals/run.js";
import { isDailyQuota } from "../../evals/rateLimit.js";
import { gradeCase } from "../../evals/checks.js";
import { summariseModel } from "../../evals/summarise.js";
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
        return {
          message: { role: "assistant", content: text },
          text,
          toolCalls: [],
          finish: "stop",
          usage: { inputTokens: 3, outputTokens: 2 },
        };
      },
    };
    const env: Env = {
      model: "fake",
      waitMs: 0,
      deps: { providers: [provider], tools: airportTools(), data: nodeStore(join(import.meta.dirname, "../../data/serving.sqlite")) },
    };
    const [row] = await runCases(env, [CASES.find((c) => c.id === "sm-5")!]);
    expect(calls).toBe(2);
    expect(row).toMatchObject({ answeredBy: "fake:fake-1", pass: true, tokens: 5 });
  });

  it("keeps asking the next case after a 429 that never cleared (the provider is not left resting)", async () => {
    let calls = 0;
    const provider: LlmProvider = {
      name: "fake",
      model: "fake-1",
      async complete() {
        if (++calls <= 5) throw new LlmError("rate_limit", "slow down", 429); // case 1: first try + MAX_WAITS retries
        const text = "ok";
        return {
          message: { role: "assistant", content: text },
          text,
          toolCalls: [],
          finish: "stop",
          usage: { inputTokens: 1, outputTokens: 1 },
        };
      },
    };
    const env: Env = {
      model: "fake",
      waitMs: 0,
      deps: { providers: [provider], tools: airportTools(), data: nodeStore(join(import.meta.dirname, "../../data/serving.sqlite")) },
    };
    const [first, second] = await runCases(env, [CASES.find((c) => c.id === "sm-5")!, CASES.find((c) => c.id === "sm-5")!]);
    expect(first!.answeredBy).toBe("none");
    expect(second!.answeredBy).toBe("fake:fake-1");
    expect(calls).toBe(6);
  });
});

describe("runner and results files", () => {
  it("a dropped reply is written down with the reason, so a data-mode row can be read afterwards", async () => {
    const text = "SFO handled 99,999,999 boardings."; // not in any tool result: the guard drops it
    const provider: LlmProvider = {
      name: "fake",
      model: "fake-1",
      async complete() {
        return {
          message: { role: "assistant", content: text },
          text,
          toolCalls: [],
          finish: "stop",
          usage: { inputTokens: 1, outputTokens: 1 },
        };
      },
    };
    const env: Env = {
      model: "fake",
      waitMs: 0,
      deps: { providers: [provider], tools: airportTools(), data: nodeStore(join(import.meta.dirname, "../../data/serving.sqlite")) },
    };
    const [row] = await runCases(env, [CASES.find((c) => c.id === "sm-5")!]);
    expect(row).toMatchObject({ answeredBy: "none", pass: false, rejectedReply: text });
    expect(row!.modelFailures).toEqual(["unverified: numbers not in the tool results: 99,999,999"]);
    const [ok] = await runCases(
      {
        ...env,
        deps: {
          ...env.deps,
          providers: [
            {
              ...provider,
              complete: async () => ({
                message: { role: "assistant", content: "hello" },
                text: "hello",
                toolCalls: [],
                finish: "stop",
                usage: { inputTokens: 1, outputTokens: 1 },
              }),
            },
          ],
        },
      },
      [CASES.find((c) => c.id === "sm-5")!],
    );
    expect(ok).not.toHaveProperty("rejectedReply");
  });

  it("a daily-quota 429 stops the model at once: no waits, no later turns, no later cases", async () => {
    let calls = 0;
    const provider: LlmProvider = {
      name: "fake",
      model: "fake-1",
      async complete() {
        calls++;
        throw new LlmError(
          "rate_limit",
          'HTTP 429 {"error":{"message":"Rate limit reached for model `x` on tokens per day (TPD): Limit 200000, Used 197459, Requested 3364."}}',
          429,
        );
      },
    };
    const env: Env = {
      model: "fake",
      waitMs: 60_000,
      deps: { providers: [provider], tools: airportTools(), data: nodeStore(join(import.meta.dirname, "../../data/serving.sqlite")) },
    };
    const rows = await runCases(env, [CASES.find((c) => c.id === "cmp-F2")!, CASES.find((c) => c.id === "sm-5")!]); // a two-turn case, then another case
    expect(calls).toBe(1);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ id: "cmp-F2", answeredBy: "none", pass: false });
    expect(rows[0]!.modelFailures![0]).toContain("tokens per day");
    expect(isDailyQuota("rate_limit: HTTP 429 tokens per minute (TPM): Limit 8000")).toBe(false);
    expect(isDailyQuota('rate_limit: HTTP 429 {"error":{"code":429,"status":"RESOURCE_EXHAUSTED"} [daily quota]')).toBe(true);
    // Gemini: RESOURCE_EXHAUSTED, the day in the quotaId
    expect(
      isDailyQuota(
        'rate_limit: HTTP 429 {"error":{"code":429,"status":"RESOURCE_EXHAUSTED","details":[{"violations":[{"quotaId":"GenerateRequestsPerDayPerProjectPerModel-FreeTier"}]}]}}',
      ),
    ).toBe(true);
    expect(
      isDailyQuota(
        'rate_limit: HTTP 429 {"error":{"code":429,"status":"RESOURCE_EXHAUSTED","details":[{"violations":[{"quotaId":"GenerateRequestsPerMinutePerProjectPerModel-FreeTier"}]}]}}',
      ),
    ).toBe(false);
  });

  const mk = (id: string, answeredBy: string): EvalRow => ({
    id,
    tags: [],
    model: "b",
    answeredBy,
    pass: true,
    checks: {},
    failures: [],
    turns: ["q"],
    reply: "r",
    toolCalls: [],
    steps: 1,
    tokens: 1,
    latencyMs: 1,
  });
  const idsIn = (file: string) => JSON.parse(readFileSync(file, "utf8")).rows.map((r: EvalRow) => r.id);
  it("a run replaces its own file: an outage rerun does not keep earlier rows, and a fresh failure is not hidden by an old judged pass", () => {
    const out = mkdtempSync(join(tmpdir(), "wr-"));
    const judged: EvalRow = {
      ...mk("c1", "groq:x"),
      judge: { total: 9, pass: true, refused: false, acceptedFalsePremise: false, evidence: { refused: "", acceptedFalsePremise: "" } },
    };
    writeResults(out, "b", "core", [judged, mk("c2", "groq:x")]);
    writeResults(out, "b", "core", [{ ...mk("c1", "groq:x"), pass: false, failures: ["bad"] }]); // fresh failure, no verdict
    const rows = JSON.parse(readFileSync(join(out, "b.core.json"), "utf8")).rows as EvalRow[];
    expect(rows.map((r) => [r.id, r.pass, r.judge])).toEqual([["c1", false, undefined]]);
    writeResults(out, "b", "core", [mk("c1", "none")]); // outage: the file says so, nothing old is kept
    expect(idsIn(join(out, "b.core.json"))).toEqual(["c1"]);
    expect(JSON.parse(readFileSync(join(out, "b.core.json"), "utf8")).rows[0].answeredBy).toBe("none");
  });
  it("a --case run has its own file and leaves the full run alone", () => {
    const out = mkdtempSync(join(tmpdir(), "wr-"));
    writeResults(out, "b", "core", [mk("c1", "groq:x"), mk("c2", "groq:x")]);
    writeResults(out, "b", "case c2", [mk("c2", "groq:y")], "b.case-c2");
    expect(idsIn(join(out, "b.core.json"))).toEqual(["c1", "c2"]);
    expect(readdirSync(out).sort()).toEqual(["b.case-c2.json", "b.case-c2.md", "b.core.json", "b.core.md"]);
  });
});

describe("judge in the runner", () => {
  const ids = ["grounded", "reasoning", "assumptions", "scope_honesty", "clarity_language"];
  const judgeSaying = (refused: boolean, premise: boolean): LlmProvider => ({
    name: "fake",
    model: "judge",
    async complete() {
      const text = JSON.stringify({
        criteria: ids.map((id) => ({ id, evidence: "q", score: 2 })),
        refused: { value: refused, evidence: "I can't" },
        accepted_false_premise: { value: premise, evidence: "none" },
      });
      return {
        message: { role: "assistant", content: text },
        text,
        toolCalls: [],
        finish: "stop",
        usage: { inputTokens: 0, outputTokens: 0 },
      };
    },
  });
  const unjudged = (id: string): EvalRow => {
    const c = CASES.find((x) => x.id === id)!;
    const g = gradeCase(c, [{ reply: "I can't give contact details.", tools: [], unverified: [] }]);
    return {
      id,
      tags: c.tags,
      model: "b",
      answeredBy: "groq:x",
      pass: g.failures.length === 0,
      checks: g.checks,
      failures: g.failures,
      turns: c.turns,
      reply: "I can't give contact details.",
      toolCalls: [],
      steps: 1,
      tokens: 1,
      latencyMs: 1,
    };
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
