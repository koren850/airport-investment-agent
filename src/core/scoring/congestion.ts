// Spec: MASTER 3.4 + 05 C3-C6 / E1-E3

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
