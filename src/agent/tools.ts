import { z } from "zod";
import type { ToolSpec } from "../llm/provider.js";
import type { AuditLog } from "./audit.js";

// All tools here are read-only (public data), so the bank-starter's risk levels / confirmations are gone.
// What stays: typed input (zod), validated BEFORE the tool runs, and every tool output carries its source.

export interface SessionState {
  sessionId: string;
  userTurn: number; // increases on every user message
  /** TODO Saturday: what the conversation is about, so "and Boston?" resolves (research/03 §5.4). */
  lastContext?: { airports?: string[]; region?: string; weights?: Record<string, number> };
}

export interface ToolContext {
  state: SessionState;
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

export function toSpec(t: ToolDef): ToolSpec {
  const json = z.toJSONSchema(t.schema) as Record<string, unknown>;
  delete json.$schema;
  return { name: t.name, description: t.description, inputSchema: json };
}

/** Thrown by tools for expected, explainable failures (returned to the model as an error result). */
export class ToolError extends Error {}

/** Every tool result should carry this, so the answer can cite source + date (research/01 §5 "Citations"). */
export interface SourceRef {
  source: string; // e.g. "FAA CY2025 Commercial Service Enplanements"
  url?: string;
  dataThrough?: string; // e.g. "2025-12"
  caveat?: string;
}
