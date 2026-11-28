import { describe, expect, it } from "vitest";
import { chatCommand } from "../../src/cli/commands/chat.js";
import { airportTools } from "../../src/core/index.js";
import { MockProvider } from "../../src/core/llm/mock.js";
import type { LlmProvider, Message } from "../../src/core/llm/provider.js";
import { nodeStore } from "../../src/cli/nodeStore.js";
import { join } from "node:path";

async function* lines(...l: string[]) {
  yield* l;
}

describe("airport chat", () => {
  it("sends earlier turns as history, skips blank lines and stops at /exit", async () => {
    const seen: Message[][] = [];
    const mock = new MockProvider();
    const spy: LlmProvider = {
      name: "mock",
      model: "mock",
      complete: async (req) => {
        seen.push(structuredClone(req.messages));
        return mock.complete(req);
      },
    };
    const replies: string[] = [];
    await chatCommand(
      { providers: [spy], tools: airportTools(), data: nodeStore(join(import.meta.dirname, "../../data/serving.sqlite")) },
      lines("Tell me about BOS", "", "and what about hubs?", "/exit", "never asked"),
      false,
      { reply: (s) => replies.push(s), info: () => {} },
    );

    expect(replies).toHaveLength(2); // blank line and the line after /exit are not questions
    const second = seen.filter((m) => m.at(-1)?.role === "user" && String(m.at(-1)?.content).startsWith("and what")).at(0)!;
    expect(second.map((m) => m.role)).toEqual(["system", "user", "assistant", "user"]);
    expect(second[1]!.content).toBe("Tell me about BOS");
    expect(second[2]!.content).toBe(replies[0]);
    expect(seen[0]!.map((m) => m.role)).toEqual(["system", "user"]); // the first question has no history
  });
});

describe("airport chat limits", () => {
  it("rejects an over-long question without asking the model", async () => {
    const info: string[] = [];
    let calls = 0;
    const spy: LlmProvider = {
      name: "mock",
      model: "mock",
      complete: async () => {
        calls++;
        throw new Error("not called");
      },
    };
    await chatCommand(
      { providers: [spy], tools: airportTools(), data: nodeStore(join(import.meta.dirname, "../../data/serving.sqlite")) },
      lines("x".repeat(1001)),
      false,
      { reply: () => {}, info: (s) => info.push(s) },
    );
    expect(calls).toBe(0);
    expect(info.join()).toMatch(/Too long/);
  });
});

describe("airport chat errors", () => {
  it("a crash in one turn is printed and the session goes on", async () => {
    const info: string[] = [];
    const replies: string[] = [];
    let n = 0;
    const mock = new MockProvider();
    const flaky: LlmProvider = {
      name: "mock",
      model: "mock",
      complete: async (req) => {
        if (n++ === 0) throw new TypeError("bug in the code");
        return mock.complete(req);
      },
    };
    await chatCommand(
      { providers: [flaky], tools: airportTools(), data: nodeStore(join(import.meta.dirname, "../../data/serving.sqlite")) },
      lines("first", "Tell me about BOS"),
      false,
      { reply: (s) => replies.push(s), info: (s) => info.push(s) },
    );
    expect(info.join("\n")).toContain("bug in the code");
    expect(replies).toHaveLength(1); // the second question was still answered
  });
});
