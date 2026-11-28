import type { DataStore } from "../data/store.js";
import type { MetricsRow } from "../data/metrics.js";
import { DELAY_EVENTS, type DelayEvent } from "../data/context.js";
import { AIRSIDE } from "./config.js";
import { percentile } from "./score.js";

// Delay statistics (E1) and a congestion index. Operational only: legal limits are shown next to it, never mixed in.

interface DirStats {
  flights: number;
  cancelPct: number;
  del15Pct: number;
  avgDelayMin: number | null;
  avgTaxiMin: number | null;
  nasMinPerFlight: number | null;
}
export interface DelayStats {
  airport: string;
  window: string;
  months: number;
  dep?: DirStats;
  arr?: DirStats;
  temporaryEvent?: EventCaveat;
}

/** Arrival delays with and without the months of a known temporary event (context.ts DELAY_EVENTS). */
export interface EventCaveat {
  what: string;
  eventMonths: string; // "Apr 2026 - Sep 2026"
  url: string;
  arrDelayPctFullWindow: number;
  arrDelayPctOutsideEvent: number;
  nasMinPerArrivalFullWindow: number | null;
  nasMinPerArrivalOutsideEvent: number | null;
  monthsOutsideEvent: number;
  airsideThresholdsMetOutsideEvent: boolean; // the airside_delay test (config AIRSIDE) on the months outside the event
  note: string;
}

const MONTH_NAMES = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
/** 202510 -> "Oct 2025" */
const monthLabel = (yyyymm: unknown) => `${MONTH_NAMES[Number(String(yyyymm).slice(4)) - 1]} ${String(yyyymm).slice(0, 4)}`;

/** 12-month delay figures per direction, from the prebuilt delay_12m table. del15 / (flights - cancelled). */
export async function delayStats(data: DataStore, airport: string): Promise<DelayStats> {
  const rows = await data.all<Record<string, number | string | null>>(
    `SELECT dir, window_from, window_to, months, flights, cancel_pct, del15_pct, avg_delay_min, avg_taxi_min, nas_min_per_flight
     FROM delay_12m WHERE airport = ?`,
    [airport],
  );
  const side = (dir: string): DirStats | undefined => {
    const r = rows.find((x) => x.dir === dir);
    return (
      r && {
        flights: r.flights as number,
        cancelPct: r.cancel_pct as number,
        del15Pct: r.del15_pct as number,
        avgDelayMin: r.avg_delay_min as number | null,
        avgTaxiMin: r.avg_taxi_min as number | null,
        nasMinPerFlight: dir === "arr" ? (r.nas_min_per_flight as number | null) : null,
      }
    );
  };
  const w = rows[0];
  const temporaryEvent = w ? await eventCaveat(data, airport, w.window_from as number, w.window_to as number) : undefined;
  return {
    airport,
    window: w ? `${monthLabel(w.window_from)} - ${monthLabel(w.window_to)}` : "none",
    months: (w?.months as number) ?? 0,
    dep: side("dep"),
    arr: side("arr"),
    ...(temporaryEvent && { temporaryEvent }),
  };
}

/**
 * If a temporary event (runway closure, ...) falls inside the delay window, the arrival delay rate for the whole
 * window and for the months outside the event. Undefined when the airport has no such event or no month outside it.
 */
export async function eventCaveat(
  data: DataStore,
  airport: string,
  from: number,
  to: number,
  events: DelayEvent[] = DELAY_EVENTS,
): Promise<EventCaveat | undefined> {
  const e = events.find((x) => x.iata === airport && x.from <= to && x.to >= from);
  if (!e) return undefined;
  const arrivals = (outsideOnly: boolean) =>
    data.all<{ pct: number | null; nas: number | null; months: number }>(
      `SELECT ROUND(100.0 * SUM(del15) / (SUM(flights) - SUM(cancelled)), 2) pct, ROUND(SUM(nas_min) / SUM(flights), 2) nas, COUNT(*) months
     FROM otp_airport_month WHERE airport = ? AND dir = 'arr' AND year * 100 + month BETWEEN ? AND ?${outsideOnly ? " AND year * 100 + month NOT BETWEEN ? AND ?" : ""}`,
      outsideOnly ? [airport, from, to, e.from, e.to] : [airport, from, to],
    );
  const [[all], [outside]] = await Promise.all([arrivals(false), arrivals(true)]);
  if (!all || !outside || all.pct === null || outside.pct === null) return undefined;
  const eventMonths = `${monthLabel(Math.max(e.from, from))} - ${monthLabel(Math.min(e.to, to))}`;
  const met = outside.pct / 100 >= AIRSIDE.arrDelayRate && (outside.nas ?? 0) >= AIRSIDE.nasMinPerArrival;
  return {
    what: e.what,
    eventMonths,
    url: e.sourceUrl,
    arrDelayPctFullWindow: all.pct,
    arrDelayPctOutsideEvent: outside.pct,
    nasMinPerArrivalFullWindow: all.nas,
    nasMinPerArrivalOutsideEvent: outside.nas,
    monthsOutsideEvent: outside.months,
    airsideThresholdsMetOutsideEvent: met,
    note:
      `The ${all.months}-month window contains a temporary event (${eventMonths}): ${e.what}. Arrivals 15+ minutes late: ${all.pct}% over the full window, ` +
      `${outside.pct}% in the ${outside.months} months outside the event. The full-window delay figures are inflated by it, so do not read them as the airport's permanent state. ` +
      `The months outside the event are a different season, so they are not a like-for-like baseline. On them the airside_delay thresholds are ${met ? "still met, so the airside flag applies to the score" : "not met, so the score lists the flag as airside_event and does not apply it"}.`,
  };
}

/** Pairs of airports whose 12-month delay rates are within DELAY_TIE_POINTS: said out loud so 20.99% vs 21.01% is not called a difference. */
export function delayTies(stats: DelayStats[], tiePoints: number): string[] {
  const out: string[] = [];
  for (const [dir, label] of [
    ["dep", "departure"],
    ["arr", "arrival"],
  ] as const)
    for (let i = 0; i < stats.length; i++)
      for (let j = i + 1; j < stats.length; j++) {
        const a = stats[i]!,
          b = stats[j]!;
        const x = a[dir]?.del15Pct,
          y = b[dir]?.del15Pct;
        if (x === undefined || y === undefined || a.airport === b.airport) continue;
        const gap = Math.round(Math.abs(x - y) * 100) / 100;
        if (gap < tiePoints)
          out.push(
            `${a.airport} and ${b.airport} ${label} delay rates (${x}% and ${y}%) are ${gap} points apart, under ${tiePoints}: a tie. Do not call either airport better or worse on this measure.`,
          );
      }
  return out;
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
    depDelay: pc((r) => r.depDelayPct),
    arrDelay: pc((r) => (r.arrDelayPct === undefined ? undefined : r.arrDelayPct * 100)),
    taxiOut: pc((r) => r.taxiOutMin),
    nas: pc((r) => r.nasPerArr),
  };
  const components = { delay: avg(Object.values(delayParts)), runwayLoad: pc((r) => r.opsPerRunway), fullness: pc((r) => r.loadFactor) };
  const ok =
    (a?.hub === "L" || a?.hub === "M") &&
    components.delay !== undefined &&
    components.runwayLoad !== undefined &&
    components.fullness !== undefined;
  return {
    airport,
    peerCount: pool.length,
    delayParts,
    components,
    index: ok ? Math.round(0.5 * components.delay! + 0.25 * components.runwayLoad! + 0.25 * components.fullness!) : null,
    caveat: ok
      ? "Percentiles among the 65 large and medium hubs. Operational only: caps, curfews and slots are listed separately."
      : "No index: it is defined only for the 65 large and medium hubs with complete data. Components are shown where they exist.",
  };
}
