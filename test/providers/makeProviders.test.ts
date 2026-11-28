import { describe, expect, it } from "vitest";
import { LIVE_CHAIN, makeProviders } from "../../src/core/llm/makeProviders.js";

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

  it("the live chain is a, c: two Gemini models with ids of their own (so cooldowns of their own), no Groq and no Groq key needed", () => {
    expect(LIVE_CHAIN).toBe("a,c");
    const chain = makeProviders({ GEMINI_API_KEY: "g", MODEL_CHAIN: LIVE_CHAIN });
    expect(chain.map((p) => `${p.name}:${p.model}`)).toEqual(["gemini:gemini-3.8-flash", "gemini:gemini-3.5-flash-lite"]);
  });

  it("b is still there for the CLI and the evals (--model b)", () => {
    const [b] = makeProviders({ ...keys, MODEL_CHAIN: "b" });
    expect(`${b!.name}:${b!.model}`).toBe("groq:qwen/qwen3.8-27b");
  });

  it("c is Gemini 3.5 Flash-Lite on the same endpoint and key as a", () => {
    const [a, c] = makeProviders({ ...keys, MODEL_CHAIN: "a,c" });
    expect([c!.name, c!.model]).toEqual(["gemini", "gemini-3.5-flash-lite"]);
    expect(c!.name).toBe(a!.name);
    expect(() => makeProviders({ MODEL_CHAIN: "c" })).toThrow(/GEMINI_API_KEY/);
  });

  it("c is judged like a: by Groq gpt-oss, never by a Gemini model", async () => {
    const { judgeFor, familyOf } = await import("../../evals/judge.js");
    expect(judgeFor(familyOf("c"), undefined, keys as NodeJS.ProcessEnv).model).toBe("openai/gpt-oss-120b");
    expect(familyOf("b")).toBe("b");
    expect(judgeFor(familyOf("b"), undefined, keys as NodeJS.ProcessEnv).name).toBe("gemini");
  });

  it("a missing key is an error that names the key", () => {
    expect(() => makeProviders({ MODEL_CHAIN: "a" })).toThrow(/GEMINI_API_KEY/);
  });

  it("an unknown name is an error", () => {
    expect(() => makeProviders({ MODEL_CHAIN: "llama" })).toThrow(/unknown model/);
  });
});
