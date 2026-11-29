// What a tool is: its definition, the context it runs in, the errors it may throw and the source reference every result carries.

import { z } from "zod";
import type { ToolSpec } from "../llm/provider.js";
import type { DataStore } from "../data/store.js";

// Every tool is read-only: fixed SQL, typed input (zod, checked BEFORE the tool runs), and a result that carries its sources.

/** What a tool gets when it runs. The CLI and data mode give only the data. */
interface ToolContext {
  data: DataStore;
  known?: () => ReadonlySet<number>; // inside the agent: the numbers of the question and of this turn's earlier tool results (calculate accepts only these)
}

/**
 * One tool: the name and the description the model sees, the zod schema of its input, and the function that runs it.
 * Every caller parses the input with `schema` first, so `run` only gets input that passed it.
 */
export interface ToolDef<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  schema: S;
  run(input: z.infer<S>, ctx: ToolContext): Promise<unknown>;
}

/** Returns the definition as it is. It exists for the types: `run`'s input is inferred from the tool's own schema. */
export function defineTool<S extends z.ZodType>(def: ToolDef<S>): ToolDef<S> {
  return def;
}

/** The JSON Schema the model sees, made from the same zod schema that validates its answer. */
export function toSpec(t: ToolDef): ToolSpec {
  const json = z.toJSONSchema(t.schema) as Record<string, unknown>;
  delete json.$schema;
  return { name: t.name, description: t.description, inputSchema: json };
}

/** Thrown by tools for expected, explainable failures (returned to the model as an error result). */
export class ToolError extends Error {}

/** lookup_airport found no airport for `query`. The model reads the message; data mode reads `query` and says the same in fixed words. */
export class AirportNotFound extends ToolError {
  constructor(readonly query: string) {
    super(
      `not found: "${query}" is not in the US airport data (no code, name or city matches). ` +
        "Tell the user it was not found in the US data, give no figures for it, and suggest a 3-letter IATA code (for example SFO) or a US city name.",
    );
  }
}

/** A data date goes to the model by month ("2026-11"): the day of a download is noise, and the number guard would have to accept it as a number. */
export const toMonth = (date?: string): string | undefined => date?.replace(/^(\d{4}-\d{2})-\d{2}$/, "$1");

/** Every tool result carries these, so the answer can cite the dataset and its date. */
export interface SourceRef {
  source: string; // e.g. "FAA CY2025 Commercial Service Enplanements"
  url?: string;
  dataThrough?: string; // e.g. "2025-12"
  caveat?: string;
}
