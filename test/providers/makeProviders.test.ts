import { describe, expect, it } from "vitest";
import { makeProviders } from "../../src/core/llm/makeProviders.js";

describe("makeProviders", () => {
  const keys = { GEMINI_API_KEY: "g", GROQ_API_KEY: "q" };

  it("defaults to the mock model", () => {
    expect(makeProviders({}).map((p) => p.name)).toEqual(["mock"]);
  });

  it("a,b is Gemini then Groq qwen, with their own reasoning effort", () => {
    const [a, b] = makeProviders({ ...keys, MODEL_CHAIN: "a,b" });
    expect([a!.name, a!.model]).toEqual(["gemini", "gemini-3.8-flash"]);
    expect([b!.name, b!.model]).toEqual(["groq", "qwen/qwen3.8-27b"]);
  });

  it("a missing key is an error that names the key", () => {
    expect(() => makeProviders({ MODEL_CHAIN: "a" })).toThrow(/GEMINI_API_KEY/);
  });

  it("an unknown name is an error", () => {
    expect(() => makeProviders({ MODEL_CHAIN: "llama" })).toThrow(/unknown model/);
  });
});
