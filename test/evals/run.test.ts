import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CASES } from "../../evals/cases.js";
import { runCases, type Env } from "../../evals/run.js";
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
});
