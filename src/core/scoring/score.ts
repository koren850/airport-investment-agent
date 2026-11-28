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

// Pure functions, no I/O. Rule ids (C3..C6) are explained in config.ts.

export interface RawMetrics extends Partial<Record<Input, number>> {
  iata: string;
  hub: Hub;
  addedEnplanements?: number; // TAF FY2035 - FY2025
  arrDelayPct?: number; // fraction, 12 months
  nasPerArr?: number; // NAS delay minutes per scheduled arrival
  // Set only for an airport with a known temporary delay event in the window (context.ts DELAY_EVENTS):
  // how many months of the window lie outside it (0 = none), and the same two figures on those months.
  monthsOutsideEvent?: number;
  arrDelayPctOutsideEvent?: number;
  nasPerArrOutsideEvent?: number;
  maxRunwayFt?: number;
  peakMonthFactor?: number;
  cargoShare?: number;
}
/** Seed-list facts. A fact named in `unverified` gives a flag and text only, never a multiplier. */
export interface Facts {
  capUtil?: number;
  gateCap?: boolean; // a legal cap on gates, all of them in use: scored like a passenger cap that is near, not one that binds (docs/scoring.md)
  curfew?: boolean;
  slot?: boolean;
  projectYear?: number;
}
export interface AirportMetrics extends RawMetrics {
  pct: Partial<Record<Input, number>>;
  facts?: Facts;
  unverified?: (keyof Facts)[];
}

export type Sort = "score" | "enplanements" | "addedEnplanements";
export type OpportunityType = "terminal" | "airside" | "constrained-by-law" | "insufficient";
export interface ScoreResult {
  iata: string;
  hub: Hub;
  enpl?: number;
  addedEnplanements?: number;
  score: number | null;
  low?: number;
  high?: number;
  base: number;
  confidence: number;
  subs: Record<Part, number | undefined>;
  multiplier: number;
  flags: string[]; // every flag that applies
  reported: string[]; // flags that rest on an unverified seed fact: text only, no effect on the score
  verdict: string;
  rule: VerdictRule; // which verdict rule fired, so a page need not match the English text
  opportunityType: OpportunityType;
}
export type VerdictRule =
  "insufficient_data" | "airside" | "law" | "recent_project" | "not_now" | "strong" | "strong_dampened" | "watch" | "low";

const isNum = (x: unknown): x is number => typeof x === "number" && Number.isFinite(x);
/** Mean of the numbers present. Nothing present = undefined, never 0 or NaN (bug 1). */
const mean = (xs: (number | undefined)[]) => {
  const ys = xs.filter(isNum);
  return ys.length ? ys.reduce((s, x) => s + x, 0) / ys.length : undefined;
};
const parts = Object.keys(PARTS) as Part[];

/** C3: 0-100 rank of v among its peers, ties count half. Missing v or fewer than MIN_PEERS peers = undefined. */
export function percentile(v: number | undefined, peers: (number | undefined)[], invert = false): number | undefined {
  const xs = peers.filter(isNum);
  if (!isNum(v) || xs.length < MIN_PEERS) return undefined;
  const p = (100 * (xs.filter((x) => x < v).length + 0.5 * xs.filter((x) => x === v).length)) / xs.length;
  return invert ? 100 - p : p;
}

/** C3: percentiles inside each hub class. Done once at build time; the score only reads `pct`. */
export function toPercentiles(rows: RawMetrics[]): AirportMetrics[] {
  // small base: growth rates of tiny airports are noise, so drop them BEFORE ranking
  const clean = rows.map((r) => (isNum(r.enpl) && r.enpl < SMALL_BASE ? { ...r, cagr19: undefined, cagr2y: undefined } : r));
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

/** Which seed fact each flag rests on. Flags from data (delay, runway, ...) have none. */
const FACT_OF: Partial<Record<Flag, (keyof Facts)[]>> = {
  cap_binds: ["capUtil"],
  cap_near: ["capUtil", "gateCap"],
  slot_controlled: ["slot"],
  recent_project: ["projectYear"],
  curfew: ["curfew"],
};

/** C5 airside test: both thresholds must be met. A missing figure fails it. The one definition, used by the scorer and by the tools' event caveat. */
export const passesAirside = (
  nasPerArr: number | undefined,
  arrDelayRate: number | undefined,
  t: Cutoffs["airside"] = CUTOFFS.airside,
): boolean => isNum(nasPerArr) && isNum(arrDelayRate) && nasPerArr >= t.nasMinPerArrival && arrDelayRate >= t.arrDelayRate;

/** C5: which constraints apply. A flag from an unverified fact is listed but has factor 1. */
function constraints(a: AirportMetrics, now: number, cut: Cutoffs) {
  const big = a.hub === "L" || a.hub === "M";
  const airside = big && passesAirside(a.nasPerArr, a.arrDelayPct, cut.airside);
  // With a known temporary event in the window, the test must also hold on the months outside it; otherwise the flag is shown, not applied.
  // No month outside the event (or a missing figure) is no evidence of a lasting limit, so the flag is not applied then either.
  const lasting = a.monthsOutsideEvent === undefined || passesAirside(a.nasPerArrOutsideEvent, a.arrDelayPctOutsideEvent, cut.airside);
  const f = a.facts ?? {};
  const cap = f.capUtil ?? 0;
  const hits: Record<Flag, boolean> = {
    cap_binds: cap >= CAP.binds,
    cap_near: cap < CAP.binds && (cap >= CAP.near || f.gateCap === true),
    slot_controlled: f.slot === true,
    airside_delay: airside && lasting,
    airside_event: airside && !lasting,
    recent_project: f.projectYear !== undefined && now - f.projectYear <= RECENT_PROJECT_YEARS,
    short_runway: big && (a.maxRunwayFt ?? Infinity) < SHORT_RUNWAY_FT,
    curfew: f.curfew === true,
    carrier_concentration: a.hub !== "N" && (a.topShare ?? 0) > CARRIER_SHARE,
    seasonal: (a.peakMonthFactor ?? 0) >= SEASONAL_FACTOR,
    cargo_hub: (a.cargoShare ?? 0) > CARGO_SHARE,
    small_base: (a.enpl ?? Infinity) < SMALL_BASE,
  };
  const flags = (Object.keys(hits) as Flag[]).filter((id) => hits[id]);
  // a flag is "reported" when a fact it rests on is present and unverified
  const reported = flags.filter((id) => FACT_OF[id]?.some((k) => f[k] !== undefined && a.unverified?.includes(k)));
  const applied = flags.filter((id) => !reported.includes(id)); // these move the score
  return { flags, reported, applied, multiplier: applied.reduce((m, id) => m * cut.x[id], 1) };
}

/** C4: weighted mean of the parts that exist plus the size prior, as a share of the weights that exist. */
function blend(subs: Record<Part, number | undefined>, hub: Hub, w: Weights) {
  const have = parts.filter((p) => isNum(subs[p]));
  const top = have.reduce((s, p) => s + w[p] * (subs[p] as number), 0) + w.size * SIZE_PRIOR[hub];
  return top / (have.reduce((s, p) => s + w[p], 0) + w.size);
}

/** C6: first matching rule wins. The text follows the kind of opportunity, so SNA never reads "airside". */
function verdict(
  score: number | null,
  conf: number,
  mult: number,
  applied: Flag[],
  cut: Cutoffs,
): { text: string; type: OpportunityType; rule: VerdictRule } {
  const VERDICT = cut.verdict;
  if (conf < VERDICT.minConfidence || score === null)
    return { text: "Insufficient data - not ranked", type: "insufficient", rule: "insufficient_data" };
  const dampened = mult < VERDICT.notTerminalBelow;
  // Airside comes first: an airport with both problems (LGA, DCA: delays and slots) reads "airside", the larger cut.
  if (dampened && applied.includes("airside_delay"))
    return { text: "Airfield-constrained: capacity play is airside, not terminal", type: "airside", rule: "airside" };
  // A legal limit decides when the legal flags alone come to 0.75 or under, so ONE verified x0.75 flag (slots, or a cap at 85-95%) is enough.
  // A curfew alone (0.9) is not, also next to a larger cut of another kind: SAN (new terminal x0.7, curfew x0.9) reads "Capacity just added".
  const legal = applied.filter((f) => FLAGS[f].law).reduce((m, f) => m * cut.x[f], 1);
  if (legal < 1 && legal <= VERDICT.notTerminalBelow)
    return { text: "Constrained by law (cap, curfew or slots): not a terminal play", type: "constrained-by-law", rule: "law" };
  if (dampened) {
    if (applied.includes("recent_project")) return { text: "Capacity just added", type: "terminal", rule: "recent_project" };
    return {
      text: `Not now: ${applied
        .filter((f) => cut.x[f] < 1)
        .map((f) => FLAGS[f].reason)
        .join("; ")}`,
      type: "terminal",
      rule: "not_now",
    };
  }
  if (score >= VERDICT.strong && mult >= VERDICT.strongMinMultiplier) return { text: "Strong candidate", type: "terminal", rule: "strong" };
  // a high score held back by a multiplier between the two limits is listed, not called strong
  if (score >= VERDICT.strong) return { text: "Watchlist", type: "terminal", rule: "strong_dampened" };
  if (score >= VERDICT.watch) return { text: "Watchlist", type: "terminal", rule: "watch" };
  return { text: "Low priority", type: "terminal", rule: "low" };
}

/** Score one airport from its stored percentiles. No peers argument: percentiles were fixed at build time. */
export function scoreAirport(a: AirportMetrics, w: Weights = WEIGHTS, now = NOW_YEAR, cut: Cutoffs = CUTOFFS): ScoreResult {
  // confidence divides by the part weights: with none above 0 it would be NaN, so the default weights stand in
  if (!parts.some((p) => w[p] > 0)) w = WEIGHTS;
  const subs = Object.fromEntries(parts.map((p) => [p, mean(PARTS[p].map((k) => a.pct[k]))])) as ScoreResult["subs"];
  // C4 confidence = data completeness only. Size prior and multiplier are not in it (bug 2).
  const seen = (p: Part) => PARTS[p].filter((k) => isNum(a.pct[k])).length / PARTS[p].length;
  const confidence = parts.reduce((s, p) => s + w[p] * seen(p), 0) / parts.reduce((s, p) => s + w[p], 0);
  const base = blend(subs, a.hub, w);
  const c = constraints(a, now, cut);
  const ok = confidence >= cut.verdict.minConfidence;
  const score = ok ? Math.round(base * c.multiplier) : null;
  // C4 range: fill every missing input with a weak (25) or strong (75) percentile
  const filled = (fill: number) => {
    const s = Object.fromEntries(parts.map((p) => [p, mean(PARTS[p].map((k) => a.pct[k] ?? fill))])) as ScoreResult["subs"];
    return Math.round(blend(s, a.hub, w) * c.multiplier);
  };
  const v = verdict(score, confidence, c.multiplier, c.applied, cut);
  return {
    iata: a.iata,
    hub: a.hub,
    enpl: a.enpl,
    addedEnplanements: a.addedEnplanements,
    score,
    low: score === null ? undefined : Math.min(score, filled(25)),
    high: score === null ? undefined : Math.max(score, filled(75)),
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
  w: Weights = WEIGHTS,
  now = NOW_YEAR,
  sortBy: Sort = "score",
  cut: Cutoffs = CUTOFFS,
): ScoreResult[] {
  const key = (r: ScoreResult) => (sortBy === "score" ? r.score : sortBy === "enplanements" ? r.enpl : r.addedEnplanements) ?? -Infinity;
  return rows
    .map((a) => scoreAirport(a, w, now, cut))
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
