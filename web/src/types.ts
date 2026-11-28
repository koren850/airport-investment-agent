import type { Weights } from "../../src/core/scoring/config.js";
import type { AirportMetrics, OpportunityType, Sort, VerdictRule } from "../../src/core/scoring/score.js";

// The shape of /api/ask (built in src/worker/response.ts). Only the parts the page reads.
export type Turn = { role: "user" | "assistant"; content: string };

export interface RankedRow {
  iata: string;
  name?: string;
  hub: string; // L, M, S or N
  classRank?: number; // national place inside the hub class (equal scores share a place); absent without a score
  classSize?: number; // airports of the class that have a score
  score: number | null;
  range: string | null;
  confidence: number;
  verdict: string;
  flags: string[];
  addedBoardingsTo2035?: number;
  type?: OpportunityType;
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
interface Source {
  source: string;
  url?: string;
  dataThrough?: string;
  caveat?: string;
}
interface Attempt {
  model: string;
  ms: number;
  tokens: number;
  outcome: string;
}
/** The full result of score_airports: what the page draws and re-computes from. */
export interface ScoreFull {
  rows?: RankedRow[];
  weights?: Weights;
  sortBy?: Sort | "growth2019";
  minHub?: string;
  filter?: { region?: string; state?: string; airports?: string[] };
}
interface ToolResult {
  name: string;
  input: unknown;
  result: { full?: ScoreFull };
}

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
