import type { Weights } from "../../src/core/scoring/config.js";
import type { AirportMetrics, OpportunityType, Sort, VerdictRule } from "../../src/core/scoring/score.js";

// The shape of /api/ask (built in src/worker/response.ts). Only the parts the page reads.
export type Turn = { role: "user" | "assistant"; content: string };

export interface Row {
  iata: string;
  name?: string;
  hub: string; // L, M, S or N
  score: number | null;
  range: string | null;
  confidence: number;
  verdict: string;
  flags: string[];
  addedBoardingsTo2035?: number;
  type?: "terminal" | "airside" | "constrained-by-law";
  lat?: number;
  lon?: number;
  reported?: string[];
  rule?: VerdictRule;
  // Extra fields of the full rows: what a browser needs to explain and re-compute the score.
  base?: number;
  multiplier?: number;
  subs?: Partial<Record<"growth" | "pressure" | "scale" | "mix", number>>;
  metrics?: AirportMetrics;
}
export interface Source { source: string; url?: string; dataThrough?: string; caveat?: string }
export interface Attempt { model: string; ms: number; tokens: number; outcome: string }
/** The full result of score_airports: what the page draws and re-computes from. */
export interface ScoreFull { rows?: Row[]; weights?: Weights; sortBy?: Sort; minHub?: string; filter?: { region?: string; state?: string; airports?: string[] } }
export interface ToolResult { name: string; input: unknown; result: { full?: ScoreFull } }

export interface Answer {
  reply: string;
  lang: "he" | "en";
  model: string;
  attempts: Attempt[];
  toolResults: ToolResult[];
  assumptions: string[];
  sources: Source[];
  steps: number;
  finish: string;
  usage: { inputTokens: number; outputTokens: number };
  latencyMs: number;
}
