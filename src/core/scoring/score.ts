// Spec: MASTER 3.4 + 05 C3-C6 / E1-E3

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
