import { NOW_YEAR, WEIGHTS, type Weights } from "../../src/core/scoring/config.js";
import { normaliseWeights, rankAirports, scoreAirport, type ScoreResult, type Sort } from "../../src/core/scoring/score.js";
import type { Row } from "./types.js";

export type WeightKey = keyof Weights;
export const WEIGHT_LABELS: Record<WeightKey, string> = { growth: "Growth", pressure: "Terminal pressure", scale: "Scale", mix: "Carrier mix", size: "Size prior" };
export const WEIGHT_KEYS = Object.keys(WEIGHT_LABELS) as WeightKey[];

/** The same functions the server and the CLI call. Sliders can be all zero; then the default weights stand. */
export const safeWeights = (w: Weights): Weights => (WEIGHT_KEYS.some((k) => w[k] > 0) ? normaliseWeights(w) : WEIGHTS);

const merge = (row: Row, r: ScoreResult): Row => ({
  ...row, score: r.score, range: r.low === undefined ? null : `${r.low}-${r.high}`,
  confidence: Math.round(r.confidence * 100) / 100, verdict: r.verdict, flags: r.flags, reported: r.reported, base: r.base, multiplier: r.multiplier, subs: r.subs,
});

/** Score again from each row's stored percentiles, in the order scoreAirports would give. Rows without metrics keep the server order. */
export function rerank(rows: Row[], weights: Weights, sortBy: Sort = "score"): Row[] {
  const withMetrics = rows.filter((r) => r.metrics);
  const byIata = new Map(withMetrics.map((r) => [r.iata, r]));
  const ranked = rankAirports(withMetrics.map((r) => r.metrics!), safeWeights(weights), NOW_YEAR, sortBy);
  return ranked.map((r) => merge(byIata.get(r.iata)!, r));
}

/** One airport at the given weights, for the breakdown panel. */
export const scoreRow = (row: Row, weights: Weights): ScoreResult | undefined => (row.metrics ? scoreAirport(row.metrics, safeWeights(weights), NOW_YEAR) : undefined);

/** The CLI line that gives the same ranking: weights are re-normalised, so any scale works. */
export const cliLine = (w: Weights) => `npm run airport -- score --weights ${WEIGHT_KEYS.map((k) => `${k}=${Math.round(safeWeights(w)[k] * 100) / 100}`).join(",")}`;
