// Every number that shapes a score lives here: weights, thresholds, multipliers. Judgement, not a backtest.

// Rule ids in comments: C3 percentiles and weights, C4 confidence and range, C5 constraints, C6 verdict text;
// E1 congestion, E2 long haul, E3 unmet demand with its proxies P1-P4. "bug 1" = a missing growth input must not give
// NaN; "bug 2" = confidence must come from data completeness only. Both are fixed and covered by tests.
export type Hub = "L" | "M" | "S" | "N";
export type Input = "cagr19" | "cagr2y" | "tafCagr" | "loadFactor" | "upgauge" | "peakRatio" | "enpl" | "topShare";
export type Part = "growth" | "pressure" | "scale" | "mix";
export type Weights = Record<Part | "size", number>;

export const NOW_YEAR = 2026; // "now" is a parameter, never Date.now(), so a score does not change with the clock
export const MIN_PEERS = 5; // C3: fewer same-class peers than this and the input counts as missing
export const SMALL_BASE = 50_000; // C3: below this many boardings, growth rates are meaningless

/** C3 weights: growth 30, terminal pressure 30, scale 15, carrier mix 15, size prior 10. */
export const WEIGHTS: Weights = { growth: 0.3, pressure: 0.3, scale: 0.15, mix: 0.15, size: 0.1 };

/** C3: which inputs make each part. The length is the PLANNED count, so a missing input can never shrink it (bug 1). */
export const PARTS: Record<Part, Input[]> = {
  growth: ["cagr19", "cagr2y", "tafCagr"],
  pressure: ["loadFactor", "upgauge", "peakRatio"],
  scale: ["enpl"],
  mix: ["topShare"],
};
export const INVERTED: Input[] = ["topShare"]; // one dominant airline is bad, so a high share scores low
export const SIZE_PRIOR: Record<Hub, number> = { L: 80, M: 70, S: 55, N: 35 }; // judgement, not data, not in confidence

/** C5 multipliers. `law` flags come from the seed list and decide "constrained by law". */
export const FLAGS = {
  cap_binds: { x: 0.5, law: true, reason: "traffic is at 95% or more of its legal cap" },
  cap_near: { x: 0.75, law: true, reason: "traffic is at 85-95% of its legal cap, or every gate of a legal gate cap is in use" },
  slot_controlled: { x: 0.75, law: true, reason: "flights are slot controlled" },
  airside_delay: { x: 0.7, law: false, reason: "arrival delays point to the airfield, not the terminal (last 12 months)" },
  // A flag must describe a lasting condition: when the airside test passes only with the months of a known temporary event, it is shown, not applied.
  airside_event: { x: 1, law: false, reason: "arrival delays pass the airside test only with a temporary event in the window (flag only)" },
  recent_project: { x: 0.7, law: false, reason: "capacity was just added" },
  short_runway: { x: 0.85, law: false, reason: "longest runway is under 6,000 ft" },
  curfew: { x: 0.9, law: true, reason: "night curfew" },
  // Factor 1: the top-airline share is already 15% of the base (carrier mix, inverted), so a multiplier would count it twice.
  carrier_concentration: {
    x: 1,
    law: false,
    reason: "one airline has more than 60% of seats (flag only: already in the carrier mix part)",
  },
  seasonal: { x: 0.9, law: false, reason: "peak month is 2x an average month" },
  cargo_hub: { x: 1, law: false, reason: "cargo is more than 40% of departures (flag only)" },
  small_base: { x: 1, law: false, reason: "under 50,000 boardings (flag only)" },
} as const;
export type Flag = keyof typeof FLAGS;

// C5 tests
export const AIRSIDE = { nasMinPerArrival: 6.0, arrDelayRate: 0.25 };
export const CAP = { binds: 0.95, near: 0.85 };
export const RECENT_PROJECT_YEARS = 3;
export const SHORT_RUNWAY_FT = 6000;
export const CARRIER_SHARE = 0.6;
export const SEASONAL_FACTOR = 2.0;
export const CARGO_SHARE = 0.4;

/** Every cut-off the scorer reads, as one value, so the sensitivity script can vary them (scripts/sensitivity.ts). */
export interface Cutoffs {
  x: Record<Flag, number>; // multiplier per flag
  airside: typeof AIRSIDE;
  verdict: typeof VERDICT;
}

// Delay rates closer than this many percentage points are a tie (judgement): LAX 20.99% vs SNA 21.01% is not a difference.
export const DELAY_TIE_POINTS = 0.5;

// C6 verdict
export const VERDICT = { strong: 65, watch: 50, notTerminalBelow: 0.75, strongMinMultiplier: 0.85, minConfidence: 0.5 };

export const CUTOFFS: Cutoffs = {
  x: Object.fromEntries(Object.entries(FLAGS).map(([id, f]) => [id, f.x])) as Record<Flag, number>,
  airside: AIRSIDE,
  verdict: VERDICT,
};

// Fixed defaults of the tools (the model cannot forget them)
export const LONG_HAUL_MI = 2500;
export const LONG_HAUL_SENSITIVITY = [2000, 2500, 3000];

// Numbers the tools talk about but do not always return as data: the years they cover, the score scale, the
// delay and full-flight definitions, the long-haul thresholds. The number guard accepts them as plain numbers only (with a % they must come from a tool).
const DELAY_MINUTES = 15; // "late" = 15 or more minutes
export const FULL_PCT = 85; // a month is "full" when planes were at least this percent full
export const REFERENCE_NUMBERS = [2019, 2023, 2024, NOW_YEAR - 1, NOW_YEAR, 2035, 100, DELAY_MINUTES, FULL_PCT, ...LONG_HAUL_SENSITIVITY];
