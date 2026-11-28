import { describe, expect, it } from "vitest";
import { withFault } from "../../src/cli/fault.js";
import { MockProvider } from "../../src/core/llm/mock.js";

describe("FAULT=<provider>:429", () => {
  it("makes the named provider fail with a rate limit and leaves the others alone", async () => {
    const [broken] = withFault([new MockProvider()], "mock:429");
    await expect(broken!.complete({ messages: [], tools: [] })).rejects.toMatchObject({ kind: "rate_limit", status: 429 });
    expect(withFault([new MockProvider()], "gemini:429")[0]).toBeInstanceOf(MockProvider);
    expect(withFault([new MockProvider()], undefined)[0]).toBeInstanceOf(MockProvider);
  });
});
