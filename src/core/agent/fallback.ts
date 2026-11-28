import { LlmError } from "../llm/provider.js";

/** Should the turn restart on the next model? Yes for every model failure: timeout, 429, 5xx, 4xx, empty, truncated. */
export function shouldFallback(err: unknown): err is LlmError {
  return err instanceof LlmError;
}

// A turn that has no tool result to show and an honest "out of scope" answer is NOT a failure: it is sent as is.
