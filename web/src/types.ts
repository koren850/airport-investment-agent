import type { Weights } from "../../src/core/scoring/config.js";
import type { AirportMetrics, OpportunityType, Sort, VerdictRule } from "../../src/core/scoring/score.js";

// The shape of /api/ask (built in src/worker/response.ts). Only the parts the page reads.
/** One earlier turn of the conversation, as the page sends it back for a follow-up question. */
export type Turn = { role: "user" | "assistant"; content: string };

/** One airport of a ranking. The table, both maps and the breakdown all read this shape; the landing overview builds the same rows in the browser. */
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
/** A data source behind an answer. */
interface Source {
  source: string;
  url?: string;
  dataThrough?: string;
  caveat?: string;
}
/** One try of one model in the chain. */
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
/** One tool call of the turn. `full` is the complete result of score_airports, when the tool sent one. */
interface ToolResult {
  name: string;
  input: unknown;
  result: { full?: ScoreFull };
}

/** The body of a successful /api/ask response: the reply text and everything shown around it. */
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
