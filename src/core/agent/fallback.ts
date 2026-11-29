// The two rules of the fallback chain: which errors move the turn to the next model, and which models rest after a 429.

import { LlmError } from "../llm/provider.js";

/** Should the turn restart on the next model? Yes for every model failure: timeout, 429, 5xx, 4xx, empty, truncated, numbers not in the tool output. A bug in our code is not an LlmError and is never hidden. */
export function shouldFallback(err: unknown): err is LlmError {
  return err instanceof LlmError;
}

// A model that answered 429 rests for a while. In memory only: a Worker that restarts forgets it, which is fine.
const restingUntil = new Map<string, number>();

/** Puts a model to rest until `now + ms`. ask() passes "provider:model" as the key, so two models of one provider rest separately. */
export const rest = (provider: string, now: number, ms: number) => restingUntil.set(provider, now + ms);
/** Is this model still resting at `now`? A model that never rested is not. */
export const isResting = (provider: string, now: number) => (restingUntil.get(provider) ?? 0) > now;
/** Forgets every rest. The map is module state, so without this one test's 429 would be seen by the next test. */
export const clearResting = () => restingUntil.clear(); // for tests
