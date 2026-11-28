// TODO SATURDAY: long-haul share for "What is the percentage of long haul flights out of Anchorage airport?".
// Spec: research/02 §4 ("Long-haul") + §3.3, data: research/01 §2 (worked example).
//
// share = sum(departures where distance >= threshold) / sum(departures), from t100_route_year,
//   origin = code, src IN ('GEE','FJE') (domestic + international segments), class IN ('F') by default.
// Defaults + sensitivity (state these in the first sentence of the answer):
//   threshold 3,000 statute miles (show 2,000 / 2,500 / 4,000 too), scheduled passenger only (class F),
//   latest full year, non-stop segments (T-100 segment cannot see connecting itineraries).
// Also return: passenger-weighted share, top long-haul destinations, and the all-classes (incl. cargo) variant,
//   because ANC is a top cargo hub and including cargo changes the answer a lot.
// Sanity check from the data: ANC 2024 domestic class F, >= 2,000 mi = 12.0% of 39,802 departures.

export interface LongHaulResult {
  airport: string;
  year: number;
  thresholdMi: number;
  classes: string[];
  departures: number;
  longHaulDepartures: number;
  sharePct: number;
  paxSharePct: number;
  sensitivity: { thresholdMi: number; sharePct: number }[];
  topLongHaulDestinations: { dest: string; distanceMi: number; departures: number }[];
  withCargoSharePct: number;
  caveats: string[];
}

export function longHaulShare(_airport: string, _opts?: { year?: number; thresholdMi?: number; classes?: string[] }): LongHaulResult {
  throw new Error("TODO");
}
