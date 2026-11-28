import { describe, expect, it } from "vitest";
import { OpenAiCompatProvider } from "../../src/core/llm/openaiCompat.js";
import { LlmError, sanitizeError } from "../../src/core/llm/provider.js";

describe("provider error text", () => {
  it("removes organisation ids, emails and key-like tokens", () => {
    const raw = 'Rate limit reached for model in organization org_01k8abc9ZZ12 service tier on_demand; contact me@firm.com. Key gsk_abcdEFGH12345678xyz and AIzaSyD-1234567890abcdefghijk';
    const clean = sanitizeError(raw);
    expect(clean).not.toMatch(/org_01k8|me@firm|gsk_abcd|AIzaSy/);
    expect(clean).toContain("Rate limit reached");
  });
  it("keeps kind and status when an LlmError is built from an HTTP failure", async () => {
    const res = new Response('{"error":{"message":"Limit for org_9f8e7d6c5b reached"}}', { status: 429 });
    const p = new OpenAiCompatProvider({ name: "groq", model: "m", url: "http://x", apiKey: "k", effort: "low", fetch: async () => res });
    const err = await p.complete({ messages: [], tools: [] }).catch((e) => e);
    expect(err).toBeInstanceOf(LlmError);
    expect(err).toMatchObject({ kind: "rate_limit", status: 429 });
    expect(err.message).toMatch(/^rate_limit: HTTP 429/);
    expect(err.message).not.toContain("9f8e7d6c5b");
  });
});

const FAKE = ["abcd1234", "efgh5678", "ijkl9012"].join(""); // built at runtime so scanners do not see a key

describe("sanitizeError keeps readable text", () => {
  it.each(["tokens_per_minute", "token_limit_exceeded", "keys_not_configured", "meta-llama/llama-4-scout-17b-16e-instruct", "qwen/qwen3.8-27b", "gemini-3.8-flash", "HTTP 429 key not valid"])("keeps %s", (t) => {
    expect(sanitizeError(`error ${t} here`)).toContain(t);
  });
  it.each(["org-AbC123xyz", "projects/123456789", "project_number:123456789", "sk-abcdefgh12345678", "xai-abcdefgh12345678", "key=" + FAKE, "token: " + FAKE, "abcdEFGH1234abcdEFGH1234abcdEFGH1234"])("strips %s", (t) => {
    const out = sanitizeError(`x ${t} y`);
    expect(out).not.toMatch(/123456789|AbC123|abcdefgh1234|abcd1234efgh|abcdEFGH1234/);
  });
});
