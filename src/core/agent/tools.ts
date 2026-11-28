import { z } from "zod";
import type { ToolSpec } from "../llm/provider.js";
import type { DataStore } from "../data/store.js";
import type { AuditLog } from "./audit.js";

// Every tool is read-only: fixed SQL, typed input (zod, checked BEFORE the tool runs), and a result that carries its sources.

export interface ToolContext {
  data: DataStore;
  audit: AuditLog;
}

export interface ToolDef<S extends z.ZodType = z.ZodType> {
  name: string;
  description: string;
  schema: S;
  run(input: z.infer<S>, ctx: ToolContext): Promise<unknown>;
}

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

/** Every tool result carries these, so the answer can cite the dataset and its date. */
export interface SourceRef {
  source: string; // e.g. "FAA CY2025 Commercial Service Enplanements"
  url?: string;
  dataThrough?: string; // e.g. "2025-12"
  caveat?: string;
}
