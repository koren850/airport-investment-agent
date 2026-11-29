// Builds the model chain from MODEL_CHAIN: which models exist, which key each one needs, and which of them the live site uses.

import { REASONING_EFFORT } from "../../limits.js";
import { MockProvider } from "./mock.js";
import { OpenAiCompatProvider } from "./openaiCompat.js";
import type { LlmProvider } from "./provider.js";

// The environment the core may read. The CLI passes its .env, the Worker passes its bindings.
export interface ProviderEnv {
  MODEL_CHAIN?: string; // comma list, best first: "a,c" | "b" | "c" | "mock"
  GEMINI_API_KEY?: string;
  GROQ_API_KEY?: string;
}

// Words used in this project:
//   alias    = "a", "b" or "c", the id you put in MODEL_CHAIN;
//   provider = the company that serves the model (gemini, groq), the `name` below;
//   family   = the kind of model (gemini, qwen, gptoss): reasoning settings are per family and the judge must be of another family than the answerer.
// The three models the CLI and the evals can run. Two of them are in the live chain.
/**
 * The chain of the live site. c follows a: it is a Gemini model with a quota of its own (and a cooldown of its own, keyed
 * provider:model), so a 429 on a does not block it. b (Qwen on Groq's free tier) is not in it: the compare run measured 9,209 tokens
 * per question against a fallback ceiling of 4,666 (DESIGN.md section 6). When both Gemini models fail, the answer is the raw data.
 */
export const LIVE_CHAIN = "a,c";
/** The models by alias. `key` names the variable that holds the API key; `effort` is the reasoning setting of the model's family. */
const MODELS = {
  a: {
    name: "gemini",
    model: "gemini-3.8-flash",
    url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    key: "GEMINI_API_KEY",
    effort: REASONING_EFFORT.gemini,
  },
  b: {
    name: "groq",
    model: "qwen/qwen3.8-27b",
    url: "https://api.groq.com/openai/v1/chat/completions",
    key: "GROQ_API_KEY",
    effort: REASONING_EFFORT.qwen,
    stripReasoning: true,
  },
  c: {
    name: "gemini",
    model: "gemini-3.5-flash-lite",
    url: "https://generativelanguage.googleapis.com/v1beta/openai/chat/completions",
    key: "GEMINI_API_KEY",
    effort: REASONING_EFFORT.gemini,
  },
} as const;

/**
 * The model chain as providers, in the order MODEL_CHAIN lists them (best first): ask() tries them in that order.
 * With no MODEL_CHAIN the chain is the mock alone, which needs no key and no network.
 * Throws for an unknown alias and for a model whose API key is not set; the caller decides what that means (the Worker answers 503).
 * `fetchFn` replaces the global fetch, so tests run without a network.
 */
export function makeProviders(env: ProviderEnv, fetchFn?: typeof fetch): LlmProvider[] {
  const chain = (env.MODEL_CHAIN ?? "mock")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
  return chain.map((id) => {
    if (id === "mock") return new MockProvider();
    if (id !== "a" && id !== "b" && id !== "c") throw new Error(`unknown model "${id}" in MODEL_CHAIN (use a, b, c or mock)`);
    const { key, ...m } = MODELS[id];
    const apiKey = env[key];
    if (!apiKey) throw new Error(`${key} is not set (needed for model ${id})`);
    return new OpenAiCompatProvider({ ...m, apiKey, fetch: fetchFn });
  });
}
