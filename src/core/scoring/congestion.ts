// Delay figures of one airport, gaps and ties between airports, and the congestion index. Read by get_delay_stats and by unmetDemand.ts.

import type { DataStore } from "../data/store.js";
import { delayOutsideEvents, type MetricsRow } from "../data/metrics.js";
import { DELAY_EVENTS, type DelayEvent } from "../data/context.js";
import { windowLabel } from "../data/period.js";
import { passesAirside, percentile } from "./score.js";

// Delay statistics and a congestion index. Operational only: legal limits are shown next to it, never mixed in.

/** One direction (departures or arrivals) over the window. The ...Pct fields are percent (21.4). nasMinPerFlight is set for arrivals only. */
interface DirStats {
  flights: number;
  cancelPct: number;
  del15Pct: number;
  avgDelayMin: number | null;
  avgTaxiMin: number | null;
  nasMinPerFlight: number | null;
}
/** The 12-month delay figures of one airport. With no on-time data, `window` is "none", `months` is 0 and both directions are absent. */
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
  arrDelayPctOutsideEvent: number | null; // null when the event covers the whole window
  nasMinPerArrivalFullWindow: number | null;
  nasMinPerArrivalOutsideEvent: number | null;
  monthsOutsideEvent: number;
  airsideThresholdsMetOutsideEvent: boolean; // the airside_delay test (config AIRSIDE) on the months outside the event
  note: string;
}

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
    window: w ? windowLabel(w.window_from as number, w.window_to as number) : "none",
    months: (w?.months as number) ?? 0,
    dep: side("dep"),
    arr: side("arr"),
    ...(temporaryEvent && { temporaryEvent }),
  };
}

/**
 * If one or more temporary events (runway closure, ...) fall inside the delay window: the arrival figures for the whole window and for the
 * months outside the events, and what that means for the airside flag. Undefined when the airport has no event in the window.
 * The outside figures and the test are the scorer's own (delayOutsideEvents, passesAirside), so the note and the score cannot disagree.
 */
export async function eventCaveat(
  data: DataStore,
  airport: string,
  from: number,
  to: number,
  events: DelayEvent[] = DELAY_EVENTS,
): Promise<EventCaveat | undefined> {
  const outside = await delayOutsideEvents(data, airport, from, to, events);
  if (!outside) return undefined;
  const [all] = await data.all<{ rate: number | null; nas: number | null; months: number }>(
    `SELECT 1.0 * SUM(del15) / (SUM(flights) - SUM(cancelled)) rate, 1.0 * SUM(nas_min) / SUM(flights) nas, COUNT(*) months
     FROM otp_airport_month WHERE airport = ? AND dir = 'arr' AND year * 100 + month BETWEEN ? AND ?`,
    [airport, from, to],
  );
  if (!all || all.rate === null) return undefined;
  const pct = (fraction: number) => Math.round(fraction * 10000) / 100; // shown with 2 decimals; the tests below use the unrounded values
  const round2 = (n: number | null | undefined) => (n === null || n === undefined ? null : Math.round(n * 100) / 100);
  const eventMonths = outside.events.map((e) => windowLabel(Math.max(e.from, from), Math.min(e.to, to))).join(", ");
  const what = outside.events.map((e) => e.what).join("; ");
  const fullMet = passesAirside(all.nas ?? undefined, all.rate);
  const met = passesAirside(outside.nasPerArr, outside.arrDelayRate);
  const flag = !fullMet
    ? "The airside_delay thresholds are not met on the full window either, so no airside flag is involved."
    : met
      ? "On the months outside the event the airside_delay thresholds are still met, so the airside flag applies to the score."
      : outside.months === 0
        ? "With no month outside the event nothing shows a lasting airfield limit, so the score lists the flag as airside_event and does not apply it."
        : "On the months outside the event the airside_delay thresholds are not met, so the score lists the flag as airside_event and does not apply it.";
  const compare =
    outside.months === 0
      ? `The event covers the whole window, so there is no month outside it to compare with.`
      : `${pct(outside.arrDelayRate!)}% in the ${outside.months} months outside the event. The months outside the event are a different season, so they are not a like-for-like baseline.`;
  return {
    what,
    eventMonths,
    url: outside.events[0]!.sourceUrl,
    arrDelayPctFullWindow: pct(all.rate),
    arrDelayPctOutsideEvent: outside.arrDelayRate === undefined ? null : pct(outside.arrDelayRate),
    nasMinPerArrivalFullWindow: round2(all.nas),
    nasMinPerArrivalOutsideEvent: round2(outside.nasPerArr),
    monthsOutsideEvent: outside.months,
    airsideThresholdsMetOutsideEvent: met,
    note:
      `The ${all.months}-month window contains a temporary event (${eventMonths}): ${what}. Arrivals 15+ minutes late: ${pct(all.rate)}% over the full window, ${compare} ` +
      `The full-window delay figures are inflated by the event, so do not read them as the airport's permanent state. ${flag}`,
  };
}

/** How far apart two airports are on one measure, in points. `higher` is null on a tie: a tie is never ranked. */
export interface Gap {
  pointsApart: number;
  tie: boolean;
  higher: string | null;
}
/** Two airports side by side. A measure one of them lacks (a small hub has no congestion index) is left out. */
export interface DelayPair {
  airports: [string, string];
  departuresLate?: Gap;
  arrivalsLate?: Gap;
  congestionIndex?: Gap;
  temporaryEvent?: string[]; // the airports of the pair whose delay window holds a one-off event: the gap is inflated by it
}

/** The gap between the values of two airports, rounded to 2 decimals as the values are; under `tiePoints` it is a tie. */
function gapOf(o: {
  airports: [string, string];
  values: [number | null | undefined, number | null | undefined];
  tiePoints: number;
}): Gap | undefined {
  const [x, y] = o.values;
  if (x === null || x === undefined || y === null || y === undefined) return undefined;
  const pointsApart = Math.round(Math.abs(x - y) * 100) / 100;
  const tie = pointsApart < o.tiePoints;
  return { pointsApart, tie, higher: tie ? null : o.airports[x > y ? 0 : 1] };
}

/** Every two different airports of a list, in list order. */
function pairsOf<T extends { airport: string }>(stats: T[]): [T, T][] {
  const out: [T, T][] = [];
  for (let i = 0; i < stats.length; i++)
    for (let j = i + 1; j < stats.length; j++) if (stats[i]!.airport !== stats[j]!.airport) out.push([stats[i]!, stats[j]!]);
  return out;
}

/** Pairs of airports whose 12-month delay rates are within `tiePoints`: said out loud so 20.99% vs 21.01% is not called a difference. */
export function delayTies(stats: DelayStats[], tiePoints: number): string[] {
  const out: string[] = [];
  for (const [dir, label] of [
    ["dep", "departure"],
    ["arr", "arrival"],
  ] as const)
    for (const [a, b] of pairsOf(stats)) {
      const x = a[dir]?.del15Pct,
        y = b[dir]?.del15Pct;
      const gap = gapOf({ airports: [a.airport, b.airport], values: [x, y], tiePoints });
      if (gap?.tie)
        out.push(
          `${a.airport} and ${b.airport} ${label} delay rates (${x}% and ${y}%) are ${gap.pointsApart} points apart, under ${tiePoints}: a tie. Do not call either airport better or worse on this measure.`,
        );
    }
  return out;
}

/**
 * For every two airports: the gap in the share of departures and of arrivals 15+ minutes late (percentage points) and in the congestion
 * index (points of 100), each with the same tie rule as delayTies. The subtraction is done here, so the model never does it.
 * A pair names the airports that have a temporary event in the window, so a gap is never quoted without that caveat.
 */
export function delayPairs(stats: (DelayStats & { congestion: { index: number | null } })[], tiePoints: number): DelayPair[] {
  return pairsOf(stats).map(([a, b]) => {
    const airports: [string, string] = [a.airport, b.airport];
    const gap = (x?: number | null, y?: number | null) => gapOf({ airports, values: [x, y], tiePoints });
    const withEvent = [a, b].filter((s) => s.temporaryEvent).map((s) => s.airport);
    return {
      airports,
      departuresLate: gap(a.dep?.del15Pct, b.dep?.del15Pct),
      arrivalsLate: gap(a.arr?.del15Pct, b.arr?.del15Pct),
      congestionIndex: gap(a.congestion.index, b.congestion.index),
      ...(withEvent.length && { temporaryEvent: withEvent }), // the caveat travels with the gap
    };
  });
}

/**
 * The congestion index of one airport and what it is made of. Each component is on a 0-100 scale among the large and medium hubs: runwayLoad and fullness are percentiles, delay is the mean of four.
 * `index` is null for a smaller airport, or when a component is missing.
 */
export interface CongestionResult {
  airport: string;
  peerCount: number; // size of the peer group the percentiles are taken in
  index: number | null;
  components: { delay?: number; runwayLoad?: number; fullness?: number };
  delayParts: { depDelay?: number; arrDelay?: number; taxiOut?: number; nas?: number };
  caveat: string;
}

/** Mean of the values present; undefined when there is none. */
const avg = (xs: (number | undefined)[]) => {
  const ys = xs.filter((x): x is number => x !== undefined);
  return ys.length ? ys.reduce((s, x) => s + x, 0) / ys.length : undefined;
};

/** Congestion index 0-100 = 50% delay block + 25% commercial operations per runway + 25% load factor, as percentiles among the large and medium hubs. */
export function congestion(rows: MetricsRow[], airport: string): CongestionResult {
  const pool = rows.filter((r) => r.hub === "L" || r.hub === "M");
  const a = rows.find((r) => r.iata === airport);
  const pc = (get: (r: MetricsRow) => number | undefined) => percentile(a && get(a), pool.map(get));
  const delayParts = {
    depDelay: pc((r) => r.depDelayPct),
    arrDelay: pc((r) => r.arrDelayRate),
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
      ? `Percentiles among the ${pool.length} large and medium hubs. Operational only: caps, curfews and slots are listed separately.`
      : `No index: it is defined only for the ${pool.length} large and medium hubs with complete data. Components are shown where they exist.`,
  };
}
