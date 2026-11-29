// Re-ranking in the browser: the same scoring code the agent's tool runs (src/core/scoring), applied to the metrics each row carries.
// Used by the weight sliders, the score breakdown and the landing overview. No model call and no request.
import { WEIGHTS, type Weights } from "../../src/core/scoring/config.js";
import {
  type AirportMetrics,
  classRanks,
  normaliseWeights,
  rankAirports,
  scoreAirport,
  type ScoreResult,
  type Sort,
} from "../../src/core/scoring/score.js";
import { type Labels, labelsFor } from "./labels.js";
import type { RankedRow } from "./types.js";

/** The name of one weight of the scoring config. */
export type WeightKey = keyof Weights;
/** The weights in the order of the scoring config: the order of the sliders and of the CLI line. */
export const WEIGHT_KEYS = Object.keys(WEIGHTS) as WeightKey[];

const PART_KEYS = WEIGHT_KEYS.filter((k) => k !== "size");
/** Weights scaled to sum 1. With no part weight above 0 (all zero, or size only) nothing can be scored, so `fallback` stands. */
export const safeWeights = (w: Weights, fallback: Weights = WEIGHTS): Weights =>
  PART_KEYS.some((k) => w[k] > 0) ? normaliseWeights(w) : fallback;

/** A row with the fields of a new score laid over it: everything the table, the map and the breakdown read from a result. */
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

/** The sorts a score_airports result can come in. "growth2019" (fastest growing since 2019) is sorted by the tool itself, not by rankAirports. */
export type PageSort = Sort | "growth2019";

/**
 * Score again from each row's stored percentiles, in the order score_airports would give. Rows without metrics are left out; the page calls this only when every row has them.
 * The place inside the hub class is national: it is computed from `national` (the metrics of every hub airport) at the same weights,
 * and left out when `national` is not given - the rows of a region cannot tell it.
 */
export function rerank(
  rows: RankedRow[],
  weights: Weights,
  sortBy: PageSort = "score",
  fallback: Weights = WEIGHTS,
  national?: AirportMetrics[],
): RankedRow[] {
  const withMetrics = rows.filter((r) => r.metrics);
  const byIata = new Map(withMetrics.map((r) => [r.iata, r]));
  const w = safeWeights(weights, fallback);
  const ranked = rankAirports(
    withMetrics.map((r) => r.metrics!),
    { weights: w, sortBy: sortBy === "growth2019" ? "score" : sortBy },
  );
  // The same sort as the tool's: stable, so equal or missing growth keeps the score order, and missing growth goes last.
  const growth = (r: ScoreResult) => byIata.get(r.iata)?.metrics?.cagr19 ?? -Infinity;
  if (sortBy === "growth2019") ranked.sort((a, b) => growth(b) - growth(a));
  const inClass = national && classRanks(rankAirports(national, { weights: w }));
  return ranked.map((r) => ({
    ...merge(byIata.get(r.iata)!, r),
    classRank: inClass?.get(r.iata)?.classRank,
    classSize: inClass?.get(r.iata)?.classSize,
  }));
}

/** One airport at the given weights, for the breakdown panel. */
export const scoreRow = (row: RankedRow, weights: Weights, fallback: Weights = WEIGHTS): ScoreResult | undefined =>
  row.metrics ? scoreAirport(row.metrics, { weights: safeWeights(weights, fallback) }) : undefined;

/** What the server was asked, to repeat it in the terminal. */
export interface Scope {
  filter?: { region?: string; state?: string; airports?: string[] };
  minHub?: string;
  sortBy?: PageSort;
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
export function weightNote(k: WeightKey, fromServer: Weights, production: Weights = WEIGHTS, t: Labels = labelsFor("en")): string {
  return pct(fromServer[k]) === pct(production[k])
    ? t.weightDefault(pct(production[k]))
    : t.weightAsked(pct(fromServer[k]), pct(production[k]));
}

/** Fewer ranked rows than this and the summary tiles and sliders say nothing worth showing. */
export const MIN_ROWS_FOR_SUMMARY = 3;
/** Whether a ranking has enough scored rows for the summary tiles and the sliders. */
export const hasSummary = (rows: RankedRow[]) => rows.filter((r) => r.score !== null).length >= MIN_ROWS_FOR_SUMMARY;
