// Every number that shapes a score lives here: weights, thresholds, multipliers. Judgement, not a backtest.

// The method is described in DESIGN.md section 4: 4.2 percentiles, 4.3 constraint multipliers, 4.4 confidence and range, 4.5 verdicts.
import { DATA_YEAR } from "../data/period.js";

/** FAA hub class by size: Large, Medium, Small, Non-hub. Percentiles and class ranks are taken inside one class. */
export type Hub = "L" | "M" | "S" | "N";
/**
 * The eight measured inputs of a score. Each is stored raw and as a percentile inside the hub class.
 * cagr19, cagr2y: growth of boardings per year since 2019 and since 2023. tafCagr: growth per year in the FAA forecast, FY2025 to FY2035.
 * loadFactor: passengers / seats. upgauge: the change in seats per departure since 2019.
 * peakRatio: boardings now / the airport's best earlier year. enpl: boardings in the data year. topShare: the largest airline's share of seats.
 */
export type Input = "cagr19" | "cagr2y" | "tafCagr" | "loadFactor" | "upgauge" | "peakRatio" | "enpl" | "topShare";
/** The four measured parts of the base score. Each is the mean of the percentiles of its inputs (PARTS). */
export type Part = "growth" | "pressure" | "scale" | "mix";
/** The share of each part in the base score, and `size`: the share of the hub-class prior (SIZE_PRIOR). */
export type Weights = Record<Part | "size", number>;

export const NOW_YEAR = 2026; // "now" is a parameter, never Date.now(), so a score does not change with the clock
export const MIN_PEERS = 5; // fewer same-class peers than this and the input counts as missing
export const SMALL_BASE = 50_000; // below this many boardings, growth rates are meaningless

/** Default weights: growth 30, terminal pressure 30, scale 15, carrier mix 15, size prior 10. */
export const WEIGHTS: Weights = { growth: 0.3, pressure: 0.3, scale: 0.15, mix: 0.15, size: 0.1 };

/** Which inputs make each part. The length is the PLANNED count: a missing input lowers confidence, it never shrinks the count. */
export const PARTS: Record<Part, Input[]> = {
  growth: ["cagr19", "cagr2y", "tafCagr"],
  pressure: ["loadFactor", "upgauge", "peakRatio"],
  scale: ["enpl"],
  mix: ["topShare"],
};
export const INVERTED: Input[] = ["topShare"]; // one dominant airline is bad, so a high share scores low
export const SIZE_PRIOR: Record<Hub, number> = { L: 80, M: 70, S: 55, N: 35 }; // judgement, not data, not in confidence

/** Constraint multipliers (DESIGN 4.3). `law` flags come from the seed list and decide "constrained by law". */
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
/** The id of a constraint flag. */
export type Flag = keyof typeof FLAGS;

// Thresholds of the constraint tests
/** The airside test: this many NAS delay minutes per arrival or more AND this share of arrivals 15+ minutes late or more (passesAirside). */
export const AIRSIDE = { nasMinPerArrival: 6.0, arrDelayRate: 0.25 };
/** Traffic as a share of a legal cap: from `binds` up the cap binds, from `near` up it is near. */
export const CAP = { binds: 0.95, near: 0.85 };
/** A project counts as recent in its opening year and for this many years after it. */
export const RECENT_PROJECT_YEARS = 3;
/** A large or medium hub whose longest runway is shorter than this is flagged short_runway. */
export const SHORT_RUNWAY_FT = 6000;
/** One airline with more than this share of seats: carrier_concentration (not for non-hubs). */
export const CARRIER_SHARE = 0.6;
/** A busiest month this many times an average month or more: seasonal. */
export const SEASONAL_FACTOR = 2.0;
/** All-cargo flights above this share of departures: cargo_hub. */
export const CARGO_SHARE = 0.4;

/** Every cut-off the scorer reads, as one value, so the sensitivity script can vary them (scripts/sensitivity.ts). */
export interface Cutoffs {
  x: Record<Flag, number>; // multiplier per flag
  airside: typeof AIRSIDE;
  verdict: typeof VERDICT;
}

// Delay rates closer than this many percentage points are a tie (judgement): LAX 20.99% vs SNA 21.01% is not a difference.
export const DELAY_TIE_POINTS = 0.5;

// Verdict limits (DESIGN 4.5)
/**
 * strong, watch: score limits of "Strong candidate" and "Watchlist". notTerminalBelow: with a multiplier under this, the constraints
 * decide the verdict (for the legal rule, at or under it: one x0.75 cap or slot flag decides). strongMinMultiplier: "Strong candidate" also needs at least this multiplier. minConfidence: under this the
 * airport is not ranked (score null).
 */
export const VERDICT = { strong: 65, watch: 50, notTerminalBelow: 0.75, strongMinMultiplier: 0.85, minConfidence: 0.5 };

/** The cut-offs the scorer uses by default, collected from the constants above. */
export const CUTOFFS: Cutoffs = {
  x: Object.fromEntries(Object.entries(FLAGS).map(([id, f]) => [id, f.x])) as Record<Flag, number>,
  airside: AIRSIDE,
  verdict: VERDICT,
};

// Fixed defaults of the tools (the model cannot forget them)
/** The default long-haul threshold, in statute miles. */
export const LONG_HAUL_MI = 2500;
/** The thresholds get_route_mix always reports, so the share under one definition is never shown alone. */
export const LONG_HAUL_SENSITIVITY = [2000, 2500, 3000];

// Numbers the tools talk about but do not always return as data: the years they cover, the score scale, the
// delay and full-flight definitions, the long-haul thresholds. The number guard accepts them as plain numbers only (with a % they must come from a tool).
const DELAY_MINUTES = 15; // "late" = 15 or more minutes
export const FULL_PCT = 85; // a month is "full" when planes were at least this percent full
/** The reference list of the number guard (see the note above DELAY_MINUTES). */
export const REFERENCE_NUMBERS = [2019, 2023, 2024, DATA_YEAR, NOW_YEAR, 2035, 100, DELAY_MINUTES, FULL_PCT, ...LONG_HAUL_SENSITIVITY];
