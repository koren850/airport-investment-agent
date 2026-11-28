import { MockProvider } from "./mock.js";
import type { LlmProvider } from "./provider.js";

// MODEL_CHAIN is a comma list, best first: "mock" today; "a,b" once the real adapter exists.
export interface ProviderEnv {
  MODEL_CHAIN?: string;
}

export function makeProviders(env: ProviderEnv): LlmProvider[] {
  const chain = (env.MODEL_CHAIN ?? "mock").split(",").map((s) => s.trim()).filter(Boolean);
  return chain.map((id) => {
    if (id === "mock") return new MockProvider();
    throw new Error(`unknown model "${id}" in MODEL_CHAIN`);
  });
}
