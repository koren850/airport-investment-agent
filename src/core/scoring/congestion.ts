import type { DataStore } from "../data/store.js";
import type { MetricsRow } from "../data/metrics.js";
import { percentile } from "./score.js";

// Delay statistics (E1) and a congestion index. Operational only: legal limits are shown next to it, never mixed in.

export interface DirStats { flights: number; cancelPct: number; del15Pct: number; avgDelayMin: number | null; avgTaxiMin: number | null; nasMinPerFlight: number | null }
export interface DelayStats { airport: string; window: string; months: number; dep?: DirStats; arr?: DirStats }

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** 202510 -> "Oct 2025" */
const monthLabel = (yyyymm: unknown) => `${MONTH_NAMES[Number(String(yyyymm).slice(4)) - 1]} ${String(yyyymm).slice(0, 4)}`;

/** 12-month delay figures per direction, from the prebuilt delay_12m table. del15 / (flights - cancelled). */
export async function delayStats(data: DataStore, airport: string): Promise<DelayStats> {
  const rows = await data.all<Record<string, number | string | null>>(
    `SELECT dir, window_from, window_to, months, flights, cancel_pct, del15_pct, avg_delay_min, avg_taxi_min, nas_min_per_flight
     FROM delay_12m WHERE airport = ?`, [airport]);
  const side = (dir: string): DirStats | undefined => {
    const r = rows.find((x) => x.dir === dir);
    return r && { flights: r.flights as number, cancelPct: r.cancel_pct as number, del15Pct: r.del15_pct as number,
      avgDelayMin: r.avg_delay_min as number | null, avgTaxiMin: r.avg_taxi_min as number | null, nasMinPerFlight: dir === "arr" ? (r.nas_min_per_flight as number | null) : null };
  };
  const w = rows[0];
  return { airport, window: w ? `${monthLabel(w.window_from)} - ${monthLabel(w.window_to)}` : "none", months: (w?.months as number) ?? 0, dep: side("dep"), arr: side("arr") };
}

export interface CongestionResult {
  airport: string;
  peerCount: number; // size of the peer group the percentiles are taken in
  index: number | null;
  components: { delay?: number; runwayLoad?: number; fullness?: number };
  delayParts: { depDelay?: number; arrDelay?: number; taxiOut?: number; nas?: number };
  caveat: string;
}

const avg = (xs: (number | undefined)[]) => {
  const ys = xs.filter((x): x is number => x !== undefined);
  return ys.length ? ys.reduce((s, x) => s + x, 0) / ys.length : undefined;
};

/** E1: index 0-100 = 50% delay block + 25% commercial operations per runway + 25% load factor, as percentiles among the 65 large and medium hubs. */
export function congestion(rows: MetricsRow[], airport: string): CongestionResult {
  const pool = rows.filter((r) => r.hub === "L" || r.hub === "M");
  const a = rows.find((r) => r.iata === airport);
  const pc = (get: (r: MetricsRow) => number | undefined) => percentile(a && get(a), pool.map(get));
  const delayParts = {
    depDelay: pc((r) => r.depDelayPct), arrDelay: pc((r) => (r.arrDelayPct === undefined ? undefined : r.arrDelayPct * 100)),
    taxiOut: pc((r) => r.taxiOutMin), nas: pc((r) => r.nasPerArr),
  };
  const components = { delay: avg(Object.values(delayParts)), runwayLoad: pc((r) => r.opsPerRunway), fullness: pc((r) => r.loadFactor) };
  const ok = (a?.hub === "L" || a?.hub === "M") && components.delay !== undefined && components.runwayLoad !== undefined && components.fullness !== undefined;
  return {
    airport, peerCount: pool.length, delayParts, components,
    index: ok ? Math.round(0.5 * components.delay! + 0.25 * components.runwayLoad! + 0.25 * components.fullness!) : null,
    caveat: ok ? "Percentiles among the 65 large and medium hubs. Operational only: caps, curfews and slots are listed separately."
      : "No index: it is defined only for the 65 large and medium hubs with complete data. Components are shown where they exist.",
  };
}
