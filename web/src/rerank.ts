import { NOW_YEAR, WEIGHTS, type Weights } from "../../src/core/scoring/config.js";
import { normaliseWeights, rankAirports, scoreAirport, type ScoreResult, type Sort } from "../../src/core/scoring/score.js";
import type { RankedRow } from "./types.js";

export type WeightKey = keyof Weights;
export const WEIGHT_LABELS: Record<WeightKey, string> = {
  growth: "Growth",
  pressure: "Terminal pressure",
  scale: "Scale",
  mix: "Carrier mix",
  size: "Size prior",
};
export const WEIGHT_KEYS = Object.keys(WEIGHT_LABELS) as WeightKey[];

const PART_KEYS = WEIGHT_KEYS.filter((k) => k !== "size");
/** Weights scaled to sum 1. With no part weight above 0 (all zero, or size only) nothing can be scored, so `fallback` stands. */
export const safeWeights = (w: Weights, fallback: Weights = WEIGHTS): Weights =>
  PART_KEYS.some((k) => w[k] > 0) ? normaliseWeights(w) : fallback;

const merge = (row: RankedRow, r: ScoreResult): RankedRow => ({
  ...row,
  score: r.score,
  range: r.low === undefined ? null : `${r.low}-${r.high}`,
  confidence: Math.round(r.confidence * 100) / 100,
  verdict: r.verdict,
  rule: r.rule,
  type: r.opportunityType,
  flags: r.flags,
  reported: r.reported,
  base: r.base,
  multiplier: r.multiplier,
  subs: r.subs,
});

/** Score again from each row's stored percentiles, in the order scoreAirports would give. Rows without metrics are left out; the page calls this only when every row has them. */
export function rerank(rows: RankedRow[], weights: Weights, sortBy: Sort = "score", fallback: Weights = WEIGHTS): RankedRow[] {
  const withMetrics = rows.filter((r) => r.metrics);
  const byIata = new Map(withMetrics.map((r) => [r.iata, r]));
  const ranked = rankAirports(
    withMetrics.map((r) => r.metrics!),
    safeWeights(weights, fallback),
    NOW_YEAR,
    sortBy,
  );
  return ranked.map((r) => merge(byIata.get(r.iata)!, r));
}

/** One airport at the given weights, for the breakdown panel. */
export const scoreRow = (row: RankedRow, weights: Weights, fallback: Weights = WEIGHTS): ScoreResult | undefined =>
  row.metrics ? scoreAirport(row.metrics, safeWeights(weights, fallback), NOW_YEAR) : undefined;

/** What the server was asked, to repeat it in the terminal. */
export interface Scope {
  filter?: { region?: string; state?: string; airports?: string[] };
  minHub?: string;
  sortBy?: Sort;
}

/** The CLI line that gives this ranking. The slider values go in as they are: the CLI scales them to sum 1, like the page. */
export function cliLine(w: Weights, scope: Scope = {}): string {
  const f = scope.filter ?? {};
  const flags = [
    f.region && `--region ${f.region}`,
    f.state && `--state ${f.state}`,
    f.airports?.length && `--airports ${f.airports.join(",")}`,
    scope.minHub && `--min-hub ${scope.minHub}`,
    scope.sortBy && scope.sortBy !== "score" && `--sort ${scope.sortBy}`,
  ].filter(Boolean);
  const weights = `--weights ${WEIGHT_KEYS.map((k) => `${k}=${Math.round(w[k] * 1000) / 1000}`).join(",")}`;
  return ["npm run airport -- score", ...flags, weights].join(" ");
}

const pct = (x: number) => Math.round(x * 100);
/** The note under a slider: the production weight, or - when the question changed it - what the question asked for. */
export function weightNote(k: WeightKey, fromServer: Weights, production: Weights = WEIGHTS): string {
  return pct(fromServer[k]) === pct(production[k])
    ? `default ${pct(production[k])}%`
    : `from your question: ${pct(fromServer[k])}% (default ${pct(production[k])}%)`;
}

/** Fewer ranked rows than this and the summary tiles and sliders say nothing worth showing. */
export const MIN_ROWS_FOR_SUMMARY = 3;
export const hasSummary = (rows: RankedRow[]) => rows.filter((r) => r.score !== null).length >= MIN_ROWS_FOR_SUMMARY;
