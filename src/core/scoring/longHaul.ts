// Spec: MASTER 3.4 + 05 C3-C6 / E1-E3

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
