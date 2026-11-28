// TODO SATURDAY: deterministic terminal-expansion attractiveness score (0-100). Write this yourself; it is the
// core of the design doc and of the review. Spec: research/02-domain-and-scoring.md §2 (sketch in §2.6).
//
// Model (all judgement calls, exposed as config, say so in the design doc):
//   - Each input -> percentile 0-100 among SAME FAA hub class peers nationally (L/M/S/N); region only filters output.
//   - Sub-scores + weights: growth 25% (3y CY CAGR, TAF 10y CAGR), terminal pressure 30% (enpl per gate*, load factor),
//     monetisation 15% (non-aero/enpl*, scale), catchment 15% (pop/income growth*, 1 - top carrier share),
//     deliverability 15% (hub base L80/M70/S55/N35 + 10 if plan/grant).   * = often missing in public data.
//   - Missing inputs: renormalise weights over available sub-scores; never silently impute.
//   - Constraint multiplier: cap >= 95% x0.5, 85-95% x0.75, curfew x0.9, runway < 6,000 ft (M+) x0.85,
//     airside-looking delays (delay pct >= 80 & pressure < 50) x0.7, expanded in last 3 y x0.7, top carrier > 60% x0.9.
//     Cargo-dominated -> excluded. Base < 50k enplanements -> growth excluded + flag.
//   - Confidence = weighted share of inputs observed; < 0.5 -> "Insufficient data - not ranked".
//   - Range: recompute with missing inputs at peer p25 / p75.
//   - Verdict: Strong (score >= 65, conf >= 0.6, mult >= 0.85) | Watchlist | Not a terminal play (mult < 0.7).
//
// KNOWN BUGS IN THE RESEARCH SKETCH (fix when you write it):
//   1. When growth inputs are excluded (small base), avg([]) returns of = 0 -> confidence does n / of = 0/0 = NaN.
//      Guard: if of === 0, the sub-score counts as 0 observed out of its planned inputs (e.g. 0/2).
//   2. Deliverability is always { n: 1, of: 1 } (derived from hub class), so it always counts as "observed" and
//      inflates confidence by 0.15 for every airport. Either exclude it from confidence or base it on real inputs.
//
// Data sources (snapshot tables): enplanements_cy (CY growth, hub), taf_enplanements (FY forecast),
//   t100_airport_month (seats, load factor), t100_carrier_year (top carrier share), otp_airport_month (delay %),
//   runway (longest runway), curated seed file (caps, curfews, recent projects, gates if found).

export type Hub = "L" | "M" | "S" | "N";

export interface AirportMetrics {
  iata: string;
  hub: Hub;
  enpl?: number;
  cagr3y?: number; // growth
  tafCagr?: number;
  enplPerGate?: number; // terminal pressure
  loadFactor?: number;
  nonAeroPerEnpl?: number; // monetisation
  popGrowth?: number; // catchment
  incomeGrowth?: number;
  topCarrierShare?: number;
  hasPlanOrGrant?: boolean; // deliverability
  delayPct?: number; // share of departures >= 15 min late
  capUtil?: number; // passengers / regulatory cap (SNA)
  curfew?: boolean;
  maxRunwayFt?: number;
  recentProjectYear?: number;
  cargoDominated?: boolean;
}

export interface ScoreResult {
  iata: string;
  score: number | null;
  low?: number;
  high?: number;
  confidence: number;
  subs: Record<string, number | null>;
  multiplier: number;
  flags: string[];
  verdict: "Strong candidate" | "Watchlist" | "Not a terminal play (see flags)" | "Insufficient data - not ranked" | "Out of scope";
}

export interface ScoreWeights {
  growth: number;
  pressure: number;
  money: number;
  catchment: number;
  deliver: number;
}

export const DEFAULT_WEIGHTS: ScoreWeights = { growth: 0.25, pressure: 0.3, money: 0.15, catchment: 0.15, deliver: 0.15 };

/** Percentile (0-100) of v among peer values; undefined if v missing or fewer than 5 peers. */
export function percentile(_v: number | undefined, _peers: (number | undefined)[], _invert = false): number | undefined {
  throw new Error("TODO");
}

/** Score one airport against its peers (same hub class). Pure function: no I/O, easy to unit test. */
export function scoreAirport(_a: AirportMetrics, _all: AirportMetrics[], _w: ScoreWeights = DEFAULT_WEIGHTS): ScoreResult {
  throw new Error("TODO");
}

/** Score + sort a set of airports (e.g. one region) against the full national peer set. */
export function rankAirports(_subset: string[], _all: AirportMetrics[], _w: ScoreWeights = DEFAULT_WEIGHTS): ScoreResult[] {
  throw new Error("TODO");
}

/** Sensitivity check for the design doc: +/- delta per weight, report how many ranks change. */
export function weightSensitivity(_subset: string[], _all: AirportMetrics[], _delta = 0.1): { weight: keyof ScoreWeights; rankChanges: number }[] {
  throw new Error("TODO");
}
