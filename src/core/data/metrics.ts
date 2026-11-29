// Loads the per-airport metrics that the scorer and the tools read, and the delay figures outside temporary events.

import { cachedAll } from "./cache.js";
import { DELAY_EVENTS, factsFor, SEED_CONTEXT, type ContextRow, type DelayEvent } from "./context.js";
import type { DataStore, SqlRow } from "./store.js";
import { PARTS } from "../scoring/config.js";
import type { AirportMetrics } from "../scoring/score.js";

// Reads airport_metrics (built by etl/build-metrics.ts) and attaches the seed-list facts.
// Columns are named like the fields; pct_<input> columns become `pct`; SQL NULL becomes undefined.

// Units: a field named ...Rate or ...Share is a fraction (0.25), a field named ...Pct is a percent (25).
/** One airport as the tools see it: the scorer's inputs, plus the name, the place and the figures only the delay and demand tools use. */
export interface MetricsRow extends AirportMetrics {
  name?: string;
  notes?: string[];
  state?: string;
  lat?: number; // airport location, for the map
  lon?: number;
  e2019?: number; // boardings in 2019
  depDelayPct?: number; // departures 15+ minutes late over the 12-month window, in percent (21.4)
  // taxi-out minutes, and commercial operations per runway: both are inputs of the congestion index
  taxiOutMin?: number;
  opsPerRunway?: number;
  dep19?: number; // scheduled passenger departures and seats, 2019 and the data year
  dep25?: number;
  seats19?: number;
  seats25?: number;
}

/** Arrival figures on the months of a delay window that lie outside every known temporary event of one airport. Unrounded, like arrDelayRate and nasPerArr. */
export interface OutsideEvents {
  events: DelayEvent[]; // the airport's events that overlap the window, in date order
  months: number; // months of the window outside all of them; 0 = the events cover the whole window
  arrDelayRate?: number; // fraction; absent when months is 0
  nasPerArr?: number;
}

/**
 * One query per airport: every event of that airport that overlaps the window [from, to] (yyyymm) is excluded together.
 * Undefined when no event overlaps. Both the scorer's inputs (loadMetrics) and the caveat the tools show (congestion.ts) come from here.
 */
export async function delayOutsideEvents(
  data: DataStore,
  airport: string,
  from: number,
  to: number,
  events: DelayEvent[] = DELAY_EVENTS,
): Promise<OutsideEvents | undefined> {
  const mine = events.filter((e) => e.iata === airport && e.from <= to && e.to >= from).sort((a, b) => a.from - b.from || a.to - b.to);
  if (!mine.length) return undefined;
  const [r] = await cachedAll<{ rate: number | null; nas: number | null; months: number }>(
    data,
    "delay_outside_events",
    `SELECT 1.0 * SUM(del15) / (SUM(flights) - SUM(cancelled)) rate, 1.0 * SUM(nas_min) / SUM(flights) nas, COUNT(*) months
     FROM otp_airport_month WHERE airport = ? AND dir = 'arr' AND year * 100 + month BETWEEN ? AND ?` +
      mine.map(() => " AND year * 100 + month NOT BETWEEN ? AND ?").join(""),
    [airport, from, to, ...mine.flatMap((e) => [e.from, e.to])],
  );
  const some = !!r && r.months > 0 && r.rate !== null && r.nas !== null;
  return some ? { events: mine, months: r.months, arrDelayRate: r.rate!, nasPerArr: r.nas! } : { events: mine, months: 0 };
}

/** The 12-month on-time window of one airport. */
export interface DelayWindow {
  airport: string;
  window_from: number; // yyyymm
  window_to: number;
}
/** The on-time window each airport's 12-month delay figures were built on (table delay_12m). The one place the window is read at run time. */
export const delayWindows = (data: DataStore): Promise<DelayWindow[]> =>
  cachedAll<DelayWindow>(data, "delay_windows", "SELECT airport, window_from, window_to FROM delay_12m WHERE dir = 'arr'");

/**
 * The arrival delay rate (a fraction) of one airport_metrics row. The column is arrDelayRate; a table built before the rename
 * calls it arrDelayPct, with the same values. Both are read, so the Worker and the D1 table can be updated one after the other.
 * A table with neither is refused: without this column no airport would get an airside flag, silently.
 */
export function arrDelayRateOf(row: SqlRow): number | undefined {
  if (!("arrDelayRate" in row) && !("arrDelayPct" in row))
    throw new Error(
      "airport_metrics has neither an arrDelayRate nor an arrDelayPct column: rebuild it (npm run data:serve) or load data/airport_metrics.sql",
    );
  return ((row.arrDelayRate ?? row.arrDelayPct) as number | null) ?? undefined;
}

type OutsideEventInputs = Pick<AirportMetrics, "monthsOutsideEvent" | "arrDelayRateOutsideEvent" | "nasPerArrOutsideEvent">;

/**
 * Every airport of airport_metrics, ordered by IATA code and ready to score: percentiles in `pct`, the seed-list facts and notes,
 * and for an airport with a temporary delay event the arrival figures outside it. The table reads are cached (cache.ts).
 * `context` and `events` default to the lists in context.ts.
 */
export async function loadMetrics(
  data: DataStore,
  context: ContextRow[] = SEED_CONTEXT,
  events: DelayEvent[] = DELAY_EVENTS,
): Promise<MetricsRow[]> {
  const rows = await cachedAll<SqlRow>(
    data,
    "airport_metrics",
    `SELECT m.*, a.name AS name, a.state AS state, a.lat AS lat, a.lon AS lon
     FROM airport_metrics m JOIN airport a ON a.iata = m.iata ORDER BY m.iata`,
  );
  // Airports with a temporary event get the outside-event figures the scorer reads.
  const windows = await delayWindows(data);
  const outside = new Map<string, OutsideEventInputs>();
  for (const iata of new Set(events.map((e) => e.iata))) {
    const w = windows.find((x) => x.airport === iata);
    const o = w && (await delayOutsideEvents(data, iata, w.window_from, w.window_to, events));
    if (o)
      outside.set(iata, { monthsOutsideEvent: o.months, arrDelayRateOutsideEvent: o.arrDelayRate, nasPerArrOutsideEvent: o.nasPerArr });
  }
  const inputs = Object.values(PARTS).flat();
  return rows.map((r) => {
    const fields: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(r)) if (v !== null && !k.startsWith("pct_")) fields[k] = v;
    fields.arrDelayRate = arrDelayRateOf(r);
    delete fields.arrDelayPct; // the old column name never reaches a MetricsRow
    const pct = Object.fromEntries(inputs.map((k) => [k, r[`pct_${k}`]]).filter(([, v]) => v !== null && v !== undefined));
    return { ...fields, ...outside.get(r.iata as string), pct, ...factsFor(context, r.iata as string) } as unknown as MetricsRow;
  });
}
