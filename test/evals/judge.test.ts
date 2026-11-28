import { describe, expect, it } from "vitest";
import { judgeAnswer, loadItems } from "../../evals/judge.js";
import type { LlmProvider } from "../../src/core/llm/provider.js";

const judgeSaying = (...texts: string[]): LlmProvider => {
  let i = 0;
  return { name: "fake", model: "judge", async complete() {
    const text = texts[Math.min(i++, texts.length - 1)]!;
    return { message: { role: "assistant", content: text }, text, toolCalls: [], finish: "stop", usage: { inputTokens: 0, outputTokens: 0 } };
  } };
};
const ids = ["grounded", "reasoning", "assumptions", "scope_honesty", "clarity_language"];
const reply = (scores: number[]) => "```json\n" + JSON.stringify({ criteria: ids.map((id, k) => ({ id, evidence: "q", score: scores[k] })) }) + "\n```";

describe("judge", () => {
  it("parses fenced JSON and computes the pass in code", async () => {
    const j = await judgeAnswer(judgeSaying(reply([2, 2, 1, 1, 1])), { question: "q", answer: "a" });
    expect(j).toMatchObject({ scores: [2, 2, 1, 1, 1], total: 7, pass: true });
  });
  it("retries once on bad JSON, then gives up", async () => {
    expect((await judgeAnswer(judgeSaying("nope", reply([1, 1, 1, 1, 1])), { question: "q", answer: "a" })).total).toBe(5);
    await expect(judgeAnswer(judgeSaying("nope"), { question: "q", answer: "a" })).rejects.toThrow("judge_error");
  });
  it("reads the calibration skeleton with 6 slots (4 real, 2 bad)", () => {
    const items = loadItems("evals/calibration.json");
    expect(items).toHaveLength(6);
    expect(items.filter((i) => i.by === "hand")).toHaveLength(2);
  });
});
