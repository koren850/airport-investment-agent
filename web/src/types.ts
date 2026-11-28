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
}
export interface Source { source: string; url?: string; dataThrough?: string; caveat?: string }
export interface Attempt { model: string; ms: number; tokens: number; outcome: string; detail?: string }
export interface ToolResult { name: string; input: unknown; result: { full?: { rows?: Row[] } } }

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
