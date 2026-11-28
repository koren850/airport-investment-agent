import { GeminiProvider } from "./llm/gemini.js";
import { MockProvider } from "./llm/mock.js";
import { OpenAiCompatProvider, PRESETS } from "./llm/openaiCompat.js";
import type { LlmProvider } from "./llm/provider.js";

// PROVIDER = mock (default, offline) | gemini | groq | openrouter | gemini-compat
// Keys come from the environment (.env, never committed): GEMINI_API_KEY, GROQ_API_KEY, OPENROUTER_API_KEY.
// MODEL overrides the default model of the chosen provider.
// TODO Saturday: PROVIDER_CHAIN=gemini,groq -> FallbackProvider (src/llm/fallback.ts).
export function makeProvider(): LlmProvider {
  const choice = process.env.PROVIDER ?? "mock";
  if (choice === "mock") return new MockProvider();
  if (choice === "gemini") return new GeminiProvider(process.env.MODEL);
  if (choice in PRESETS) {
    const p = PRESETS[choice as keyof typeof PRESETS];
    return new OpenAiCompatProvider({ name: choice, baseURL: p.baseURL, apiKey: process.env[p.keyEnv], model: process.env.MODEL ?? p.model });
  }
  throw new Error(`unknown PROVIDER: ${choice}`);
}
