// TODO SATURDAY: congestion metrics for "Compare LA and Santa Ana airport congestion levels".
// Spec: research/02 §4 (definition) + §3.2 (LAX vs SNA facts), data: research/01 §3.5 + §7.
//
// Definition (codeable): Congestion Index 0-100 = 40% delay + 30% capacity utilisation + 30% demand-vs-limit.
//   delay          = percentile of DepDel15 share (otp_airport_month, trailing 12 months, cancelled excluded)
//   utilisation    = TAF operations per runway (proxy; FAA capacity profiles are 2014 and stale)
//   demand-vs-limit= passengers / regulatory cap where a cap exists (SNA settlement, ~96% of cap in 2025 - VERIFY),
//                    else load-factor percentile.
// ALWAYS show the components, not only the index. Lessons from the data check:
//   - one month is noisy (Aug 2026: SNA 23.6% DepDel15 vs LAX 21.8%) -> use 12 months;
//   - size != delay; SNA's binding constraint is legal (cap + curfew + 5,700 ft runway), not delay minutes.
//   - OTP covers reporting carriers only.

export interface DelayStats {
  airport: string;
  months: string; // e.g. "2025-10..2026-09"
  flights: number;
  cancelPct: number;
  depDel15Pct: number;
  avgDepDelayMin: number;
  avgTaxiOutMin: number;
}

export interface CongestionResult {
  airport: string;
  index: number | null;
  components: { delay?: number; utilisation?: number; demandVsLimit?: number };
  inputs: DelayStats & { opsPerRunway?: number; capUtil?: number; loadFactor?: number };
  caveats: string[];
}

/** Trailing-N-month delay stats from otp_airport_month (dir = 'dep'). */
export function delayStats(_airport: string, _months = 12): DelayStats {
  throw new Error("TODO");
}

export function congestion(_airport: string): CongestionResult {
  throw new Error("TODO");
}
