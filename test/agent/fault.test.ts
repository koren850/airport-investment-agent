import { describe, expect, it } from "vitest";
import { withFault } from "../../src/cli/fault.js";
import { formatEvent } from "../../src/core/format.js";
import { MockProvider } from "../../src/core/llm/mock.js";

describe("FAULT=<provider>:429", () => {
  it("makes the named provider fail with a rate limit and leaves the others alone", async () => {
    const [broken] = withFault([new MockProvider()], "mock:429");
    await expect(broken!.complete({ messages: [], tools: [] })).rejects.toMatchObject({ kind: "rate_limit", status: 429 });
    expect(withFault([new MockProvider()], "gemini:429")[0]).toBeInstanceOf(MockProvider);
    expect(withFault([new MockProvider()], undefined)[0]).toBeInstanceOf(MockProvider);
  });

  it("FAULT=<provider>:<model>:429 fails that model only", async () => {
    const other = { name: "mock", model: "other", complete: new MockProvider().complete };
    const [broken, kept] = withFault([new MockProvider(), other], "mock:mock:429");
    await expect(broken!.complete({ messages: [], tools: [] })).rejects.toMatchObject({ kind: "rate_limit" });
    expect(kept).toBe(other);
  });

  it("FAULT=<provider>:500x1 fails the first call only", async () => {
    const [flaky] = withFault([new MockProvider()], "mock:500x1");
    await expect(flaky!.complete({ messages: [], tools: [] })).rejects.toMatchObject({ kind: "server", status: 500 });
    await expect(flaky!.complete({ messages: [{ role: "user", content: "hello" }], tools: [] })).resolves.toMatchObject({ finish: "stop" });
    expect(withFault([new MockProvider()], "mock:500x")[0]).toBeInstanceOf(MockProvider); // not a status: no fault
  });
});

describe("--trace lines", () => {
  it("name the model, not only the provider: a and c are both gemini", () => {
    expect(formatEvent({ type: "attempt", provider: "gemini", model: "gemini-3.8-flash", outcome: "ok", ms: 5, tokens: 9 })).toBe(
      "model gemini:gemini-3.8-flash: ok in 5 ms, 9 tokens",
    );
    expect(formatEvent({ type: "skip", provider: "gemini", model: "gemini-3.8-flash" })).toContain(
      "model gemini:gemini-3.8-flash: skipped",
    );
  });
});
