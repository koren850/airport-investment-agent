import { LlmError } from "../llm/provider.js";

/** Should the turn restart on the next model? Yes for every model failure: timeout, 429, 5xx, 4xx, empty, truncated, numbers not in the tool output. A bug in our code is not an LlmError and is never hidden. */
export function shouldFallback(err: unknown): err is LlmError {
  return err instanceof LlmError;
}

// A model that answered 429 rests for a while. In memory only: a Worker that restarts forgets it, which is fine.
const restingUntil = new Map<string, number>();

export const rest = (provider: string, now: number, ms: number) => restingUntil.set(provider, now + ms);
export const isResting = (provider: string, now: number) => (restingUntil.get(provider) ?? 0) > now;
export const clearResting = () => restingUntil.clear(); // for tests

export const restEnds = (provider: string) => restingUntil.get(provider) ?? 0;

/** When every model is resting, the one whose rest ends first. */
export const soonest = <T extends { name: string }>(providers: T[]): T | undefined => [...providers].sort((a, b) => restEnds(a.name) - restEnds(b.name))[0];
