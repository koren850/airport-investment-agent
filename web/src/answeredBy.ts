// Which model wrote an answer, for the answer header. The response's `model` is the provider name ("gemini"), the same for
// the main model and its backup, so the model is read from the attempt that succeeded ("gemini:gemini-3.8-flash").
/** One try of one model in the chain, as the response lists it. Only what this file reads. */
interface Attempt {
  model: string;
  outcome: string;
}

/** Display names by model id. An id that is not listed is shown as it is. */
export const NAMES: Record<string, string> = {
  "gemini-3.8-flash": "Gemini 3.8 Flash",
  "gemini-3.5-flash-lite": "Gemini 3.5 Flash-Lite",
  "qwen/qwen3.8-27b": "Qwen 3.8 27B",
};

/** What the answer header says about the model. */
export interface AnsweredBy {
  /** The display name, or null when no model wrote the reply (data mode, a fixed reply). */
  name: string | null;
  /** True when an earlier model in the chain failed or was resting and a later one answered. */
  backup: boolean;
}

/** The `model` of a response that no model wrote. */
export const DATA_MODE = "none";

/** The model of the first attempt that succeeded, by its display name, without the provider prefix. With no successful attempt listed, `model` itself is named. */
export function answeredBy(model: string, attempts: Attempt[]): AnsweredBy {
  if (model === DATA_MODE) return { name: null, backup: false };
  const okAt = attempts.findIndex((a) => a.outcome === "ok");
  const id = okAt >= 0 ? attempts[okAt]!.model : model;
  const bare = id.includes(":") ? id.slice(id.indexOf(":") + 1) : id;
  return { name: NAMES[bare] ?? bare, backup: okAt > 0 };
}
