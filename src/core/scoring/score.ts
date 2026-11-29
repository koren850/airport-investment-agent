// The scorer: percentiles, constraint flags, the base score, confidence, the verdict and the ranking. Read by the tools and by the page.

import {
  CAP,
  CARGO_SHARE,
  CARRIER_SHARE,
  CUTOFFS,
  FLAGS,
  INVERTED,
  MIN_PEERS,
  NOW_YEAR,
  PARTS,
  RECENT_PROJECT_YEARS,
  SEASONAL_FACTOR,
  SHORT_RUNWAY_FT,
  SIZE_PRIOR,
  SMALL_BASE,
  WEIGHTS,
} from "./config.js";
import type { Cutoffs, Flag, Hub, Input, Part, Weights } from "./config.js";

// The scorer. Pure functions, no I/O. The method is described in DESIGN.md section 4.

/**
 * What is measured for one airport before percentiles: the eight inputs (config.ts Input, each optional) and the figures the
 * constraint tests read. A value the data does not have is absent.
 */
export interface RawMetrics extends Partial<Record<Input, number>> {
  iata: string;
  hub: Hub;
  addedEnplanements?: number; // TAF FY2035 - FY2025
  arrDelayRate?: number; // share of arrivals 15+ minutes late over the 12-month window, as a fraction (0.25 = 25%)
  nasPerArr?: number; // NAS delay minutes per scheduled arrival
  // Set only for an airport with a known temporary delay event in the window (context.ts DELAY_EVENTS):
  // how many months of the window lie outside it (0 = none), and the same two figures on those months.
  monthsOutsideEvent?: number;
  arrDelayRateOutsideEvent?: number; // a fraction, like arrDelayRate
  nasPerArrOutsideEvent?: number;
  // the longest runway, in feet
  maxRunwayFt?: number;
  // busiest month / average month, over the last 12 months
  peakMonthFactor?: number;
  // all-cargo departures as a share of all departures, a fraction
  cargoShare?: number;
}
/** Seed-list facts. A fact named in `unverified` gives a flag and text only, never a multiplier. */
export interface Facts {
  // traffic as a share of the legal cap (0.93)
  capUtil?: number;
  gateCap?: boolean; // a legal cap on gates, all of them in use: scored like a passenger cap that is near, not one that binds (docs/scoring.md)
  curfew?: boolean;
  slot?: boolean;
  // the year new gates or a new terminal opened
  projectYear?: number;
}
/**
 * RawMetrics plus what the scorer reads: the percentile of each input inside the hub class (`pct`, 0-100) and the seed-list facts.
 * This is the whole input of scoreAirport.
 */
export interface AirportMetrics extends RawMetrics {
  pct: Partial<Record<Input, number>>;
  facts?: Facts;
  unverified?: (keyof Facts)[];
}

/** The orders rankAirports can return. */
export const SORTS = ["score", "enplanements", "addedEnplanements"] as const;
/** One of SORTS. */
export type Sort = (typeof SORTS)[number];
/** What the verdict is about: a terminal project, an airfield problem, a legal limit, or too little data to say. */
export type OpportunityType = "terminal" | "airside" | "constrained-by-law" | "insufficient";
/** The score of one airport, with everything that explains it. */
export interface ScoreResult {
  iata: string;
  hub: Hub;
  enpl?: number;
  addedEnplanements?: number;
  // 0-100: base x multiplier, rounded. null = not ranked, because confidence is under the limit
  score: number | null;
  // low, high: the range of the score when every missing input is set weak or strong (absent when there is no score)
  low?: number;
  high?: number;
  // the score before the multiplier, not rounded
  base: number;
  // 0-1: how complete the inputs are
  confidence: number;
  // the score of each part, 0-100; undefined when the part has no input at all
  subs: Record<Part, number | undefined>;
  // the product of the factors of the applied flags; 1 = no constraint
  multiplier: number;
  flags: string[]; // every flag that applies
  reported: string[]; // flags that rest on an unverified seed fact: text only, no effect on the score
  verdict: string;
  rule: VerdictRule; // which verdict rule fired, so a page need not match the English text
  opportunityType: OpportunityType;
}
/**
 * The id of the verdict rule that fired, in the order verdict() tests them. "strong_dampened" reads "Watchlist":
 * a score in the strong range held back by a multiplier.
 */
export type VerdictRule =
  "insufficient_data" | "airside" | "law" | "recent_project" | "not_now" | "strong" | "strong_dampened" | "watch" | "low";

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
/** Mean of the numbers present. Nothing present = undefined, never 0 or NaN. */
const mean = (xs: (number | undefined)[]) => {
  const ys = xs.filter(isNum);
  return ys.length ? ys.reduce((s, x) => s + x, 0) / ys.length : undefined;
};
const parts = Object.keys(PARTS) as Part[];

/** Mid-rank percentile (DESIGN 4.2): 0-100 rank of v among its peers, ties count half. Missing v or fewer than MIN_PEERS peers = undefined. */
export function percentile(v: number | undefined, peers: (number | undefined)[], invert = false): number | undefined {
  const xs = peers.filter(isNum);
  if (!isNum(v) || xs.length < MIN_PEERS) return undefined;
  const p = (100 * (xs.filter((x) => x < v).length + 0.5 * xs.filter((x) => x === v).length)) / xs.length;
  return invert ? 100 - p : p;
}

/** Small base: the two historical growth rates of an airport under SMALL_BASE boardings are noise, so they are removed. */
export const dropSmallBaseGrowth = <R extends RawMetrics>(r: R): R =>
  isNum(r.enpl) && r.enpl < SMALL_BASE ? { ...r, cagr19: undefined, cagr2y: undefined } : r;

/**
 * Percentiles inside each hub class (DESIGN 4.2). Done once at build time; the score only reads `pct`.
 * The rows returned are the cleaned ones: small-base growth rates are dropped BEFORE ranking and stay dropped.
 */
export function toPercentiles<R extends RawMetrics>(rows: R[]): (R & AirportMetrics)[] {
  const clean = rows.map(dropSmallBaseGrowth);
  return clean.map((r) => {
    const peers = clean.filter((p) => p.hub === r.hub);
    const pct: AirportMetrics["pct"] = {};
    for (const k of Object.values(PARTS).flat())
      pct[k] = percentile(
        r[k],
        peers.map((p) => p[k]),
        INVERTED.includes(k),
      );
    return { ...r, pct };
  });
}

/** Airside test (DESIGN 4.3): both thresholds must be met. A missing figure fails it. The one definition, used by the scorer and by the tools' event caveat. */
export const passesAirside = (
  nasPerArr: number | undefined,
  arrDelayRate: number | undefined,
  t: Cutoffs["airside"] = CUTOFFS.airside,
): boolean => isNum(nasPerArr) && isNum(arrDelayRate) && nasPerArr >= t.nasMinPerArrival && arrDelayRate >= t.arrDelayRate;

/** The constraint flags of one airport and their combined effect on the score. */
interface Constraints {
  flags: Flag[]; // every flag that applies
  reported: Flag[]; // raised only by unverified seed facts: listed, factor 1
  applied: Flag[]; // the flags that move the score
  multiplier: number;
}

/** Which constraints apply (DESIGN 4.3). A flag raised only by unverified facts is listed but has factor 1. */
function constraints(a: AirportMetrics, now: number, cut: Cutoffs): Constraints {
  const big = a.hub === "L" || a.hub === "M";
  const airside = big && passesAirside(a.nasPerArr, a.arrDelayRate, cut.airside);
  // With a known temporary event in the window, the test must also hold on the months outside it; otherwise the flag is shown, not applied.
  // No month outside the event (or a missing figure) is no evidence of a lasting limit, so the flag is not applied then either.
  const lasting = a.monthsOutsideEvent === undefined || passesAirside(a.nasPerArrOutsideEvent, a.arrDelayRateOutsideEvent, cut.airside);
  const f = a.facts ?? {};
  const cap = f.capUtil ?? 0;
  const capBinds = cap >= CAP.binds;
  const nearByTraffic = !capBinds && cap >= CAP.near;
  const nearByGates = !capBinds && f.gateCap === true;
  const hits: Record<Flag, boolean> = {
    cap_binds: capBinds,
    cap_near: nearByTraffic || nearByGates,
    slot_controlled: f.slot === true,
    airside_delay: airside && lasting,
    airside_event: airside && !lasting,
    // a year after `now` is a project that has not opened yet: no capacity was added
    recent_project: f.projectYear !== undefined && f.projectYear <= now && now - f.projectYear <= RECENT_PROJECT_YEARS,
    short_runway: big && (a.maxRunwayFt ?? Infinity) < SHORT_RUNWAY_FT,
    curfew: f.curfew === true,
    carrier_concentration: a.hub !== "N" && (a.topShare ?? 0) > CARRIER_SHARE,
    seasonal: (a.peakMonthFactor ?? 0) >= SEASONAL_FACTOR,
    cargo_hub: (a.cargoShare ?? 0) > CARGO_SHARE,
    small_base: (a.enpl ?? Infinity) < SMALL_BASE,
  };
  // The seed facts that raised each flag. Flags from data (delay, runway, ...) have none.
  const capNearFacts: (keyof Facts)[] = [];
  if (nearByTraffic) capNearFacts.push("capUtil");
  if (nearByGates) capNearFacts.push("gateCap");
  const raisedBy: Partial<Record<Flag, (keyof Facts)[]>> = {
    cap_binds: ["capUtil"],
    cap_near: capNearFacts,
    slot_controlled: ["slot"],
    recent_project: ["projectYear"],
    curfew: ["curfew"],
  };
  const flags = (Object.keys(hits) as Flag[]).filter((id) => hits[id]);
  // "reported": every fact that raised the flag is unverified. One verified fact is enough to apply it.
  const reported = flags.filter((id) => raisedBy[id]?.every((fact) => a.unverified?.includes(fact)));
  const applied = flags.filter((id) => !reported.includes(id));
  return { flags, reported, applied, multiplier: applied.reduce((m, id) => m * cut.x[id], 1) };
}

/** Each part = the mean of its inputs' percentiles. `fill` stands in for every missing input; without it a part with no input is undefined. */
const partScores = (pct: AirportMetrics["pct"], fill?: number) =>
  Object.fromEntries(parts.map((p) => [p, mean(PARTS[p].map((k) => pct[k] ?? fill))])) as ScoreResult["subs"];

/** Base score (DESIGN 4.1): weighted mean of the parts that exist plus the size prior, as a share of the weights that exist. */
function blend(subs: ScoreResult["subs"], hub: Hub, w: Weights): number {
  const have = parts.filter((p) => isNum(subs[p]));
  const weighted = have.reduce((s, p) => s + w[p] * (subs[p] as number), 0) + w.size * SIZE_PRIOR[hub];
  const weightSum = have.reduce((s, p) => s + w[p], 0) + w.size;
  return weightSum > 0 ? weighted / weightSum : 0;
}

/** Confidence (DESIGN 4.4) = the share of the planned inputs that exist, weighted. Data completeness only: no size prior, no multiplier. */
function completeness(pct: AirportMetrics["pct"], w: Weights): number {
  const seen = (p: Part) => PARTS[p].filter((k) => isNum(pct[k])).length / PARTS[p].length;
  const partWeights = parts.reduce((s, p) => s + w[p], 0);
  // with no part weight above 0 nothing is measured, so nothing can be ranked: confidence 0, never NaN
  return partWeights > 0 ? parts.reduce((s, p) => s + w[p] * seen(p), 0) / partWeights : 0;
}

/** Verdict (DESIGN 4.5): first matching rule wins. The text follows the kind of opportunity, so SNA never reads "airside". */
function verdict(score: number | null, c: Constraints, cut: Cutoffs): { text: string; type: OpportunityType; rule: VerdictRule } {
  const limits = cut.verdict;
  if (score === null) return { text: "Insufficient data - not ranked", type: "insufficient", rule: "insufficient_data" };
  const dampened = c.multiplier < limits.notTerminalBelow;
  // Airside comes first: an airport with both problems (LGA, DCA: delays and slots) reads "airside", the larger cut.
  if (dampened && c.applied.includes("airside_delay"))
    return { text: "Airfield-constrained: capacity play is airside, not terminal", type: "airside", rule: "airside" };
  // A legal limit decides when the legal flags alone come to 0.75 or under, so ONE verified x0.75 flag (slots, or a cap at 85-95%) is enough.
  // A curfew alone (0.9) is not, also next to a larger cut of another kind: SAN (new terminal x0.7, curfew x0.9) reads "Capacity just added".
  const legal = c.applied.filter((f) => FLAGS[f].law).reduce((m, f) => m * cut.x[f], 1);
  if (legal < 1 && legal <= limits.notTerminalBelow)
    return { text: "Constrained by law (cap, curfew or slots): not a terminal play", type: "constrained-by-law", rule: "law" };
  if (dampened && c.applied.includes("recent_project")) return { text: "Capacity just added", type: "terminal", rule: "recent_project" };
  if (dampened) {
    const reasons = c.applied.filter((f) => cut.x[f] < 1).map((f) => FLAGS[f].reason);
    return { text: `Not now: ${reasons.join("; ")}`, type: "terminal", rule: "not_now" };
  }
  if (score >= limits.strong && c.multiplier >= limits.strongMinMultiplier)
    return { text: "Strong candidate", type: "terminal", rule: "strong" };
  // a high score held back by a multiplier between the two limits is listed, not called strong
  if (score >= limits.strong) return { text: "Watchlist", type: "terminal", rule: "strong_dampened" };
  if (score >= limits.watch) return { text: "Watchlist", type: "terminal", rule: "watch" };
  return { text: "Low priority", type: "terminal", rule: "low" };
}

/** What a caller may change: custom weights from a user, and the year and cut-offs for tests and the sensitivity script. */
export interface ScoreOptions {
  weights?: Weights; // default WEIGHTS
  now?: number; // the year "now", default NOW_YEAR
  cutoffs?: Cutoffs; // default CUTOFFS
}

/** Score one airport from its stored percentiles. No peers argument: percentiles were fixed at build time. */
export function scoreAirport(a: AirportMetrics, { weights = WEIGHTS, now = NOW_YEAR, cutoffs = CUTOFFS }: ScoreOptions = {}): ScoreResult {
  const negative = Object.entries(weights).find(([, x]) => !(x >= 0));
  if (negative) throw new RangeError(`weight ${negative[0]} must be 0 or more, not ${negative[1]}`);
  const subs = partScores(a.pct);
  const confidence = completeness(a.pct, weights);
  const base = blend(subs, a.hub, weights);
  const c = constraints(a, now, cutoffs);
  const ranked = confidence >= cutoffs.verdict.minConfidence;
  const score = ranked ? Math.round(base * c.multiplier) : null;
  // Range (DESIGN 4.4): the score again with every missing input set to a weak (25) or a strong (75) percentile
  const scoreWithMissingAt = (fill: number) => Math.round(blend(partScores(a.pct, fill), a.hub, weights) * c.multiplier);
  const v = verdict(score, c, cutoffs);
  return {
    iata: a.iata,
    hub: a.hub,
    enpl: a.enpl,
    addedEnplanements: a.addedEnplanements,
    score,
    low: score === null ? undefined : Math.min(score, scoreWithMissingAt(25)),
    high: score === null ? undefined : Math.max(score, scoreWithMissingAt(75)),
    base,
    confidence,
    subs,
    multiplier: c.multiplier,
    flags: c.flags,
    reported: c.reported,
    verdict: v.text,
    rule: v.rule,
    opportunityType: v.type,
  };
}

/**
 * Weights from a user (unknown or negative values are the caller's job: zod). One rule:
 * the shares asked for are kept as given, so "growth 50%" stays 50%, and the default shares of the other parts are scaled to fill the rest.
 * When nothing is left to fill (the shares asked for sum to 1 or more, or all five are given) the asked shares are scaled to sum 1 and the others get 0.
 */
export const normaliseWeights = (w: Partial<Weights>): Weights => {
  const keys = Object.keys(WEIGHTS) as (keyof Weights)[];
  const sum = (xs: number[]) => xs.reduce((s, x) => s + x, 0);
  const asked = sum(keys.map((k) => w[k] ?? 0));
  const restDefault = sum(keys.filter((k) => w[k] === undefined).map((k) => WEIGHTS[k]));
  const roomLeft = restDefault > 0 && asked < 1 - 1e-9; // 1e-9: 0.05 + 0.55 + 0.3 + 0.1 is 1.0000000000000002 in floating point
  if (roomLeft) return Object.fromEntries(keys.map((k) => [k, w[k] ?? (WEIGHTS[k] * (1 - asked)) / restDefault])) as Weights;
  if (asked === 0) return Object.fromEntries(keys.map((k) => [k, 0])) as Weights; // all five given as 0: no weights at all (the tool's schema refuses this)
  return Object.fromEntries(keys.map((k) => [k, (w[k] ?? 0) / asked])) as Weights;
};

/** Score a set of airports and sort. Ties: more added boardings first, then IATA. Missing numbers last. */
export function rankAirports(
  rows: AirportMetrics[],
  { sortBy = "score", ...options }: ScoreOptions & { sortBy?: Sort } = {},
): ScoreResult[] {
  const key = (r: ScoreResult) => (sortBy === "score" ? r.score : sortBy === "enplanements" ? r.enpl : r.addedEnplanements) ?? -Infinity;
  return rows
    .map((a) => scoreAirport(a, options))
    .sort(
      (a, b) => key(b) - key(a) || (b.addedEnplanements ?? -Infinity) - (a.addedEnplanements ?? -Infinity) || a.iata.localeCompare(b.iata),
    );
}

/**
 * Place of each scored airport inside its hub class: 1 + the number of same-class airports with a higher score, so equal scores share a place.
 * `classSize` counts the airports of the class that have a score. Pass a national ranking: scores are percentiles within the class, nationally.
 */
export function classRanks(results: ScoreResult[]): Map<string, { classRank: number; classSize: number }> {
  const out = new Map<string, { classRank: number; classSize: number }>();
  const scored = results.filter((r) => r.score !== null);
  for (const r of scored) {
    const peers = scored.filter((p) => p.hub === r.hub);
    out.set(r.iata, { classRank: 1 + peers.filter((p) => (p.score as number) > (r.score as number)).length, classSize: peers.length });
  }
  return out;
}
