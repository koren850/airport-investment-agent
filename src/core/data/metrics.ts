import { cachedAll } from "./cache.js";
import { DELAY_EVENTS, factsFor, SEED_CONTEXT, type ContextRow, type DelayEvent } from "./context.js";
import type { DataStore, SqlRow } from "./store.js";
import { PARTS } from "../scoring/config.js";
import type { AirportMetrics } from "../scoring/score.js";

// Reads airport_metrics (built by etl/build-metrics.ts) and attaches the seed-list facts.
// Columns are named like the fields; pct_<input> columns become `pct`; SQL NULL becomes undefined.

export interface MetricsRow extends AirportMetrics {
  name?: string;
  notes?: string[];
  state?: string;
  lat?: number; lon?: number; // airport location, for the map
  e2019?: number; depDelayPct?: number; taxiOutMin?: number; opsPerRunway?: number;
  dep19?: number; dep25?: number; seats19?: number; seats25?: number;
}

/** Arrival figures on the months of a delay window that lie outside every known temporary event of one airport. Unrounded, like arrDelayPct and nasPerArr. */
export interface OutsideEvents {
  events: DelayEvent[]; // the airport's events that overlap the window, in date order
  months: number; // months of the window outside all of them; 0 = the events cover the whole window
  arrDelayPct?: number; // fraction; absent when months is 0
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
  const [r] = await cachedAll<{ pct: number | null; nas: number | null; months: number }>(
    data,
    "delay_outside_events",
    `SELECT 1.0 * SUM(del15) / (SUM(flights) - SUM(cancelled)) pct, 1.0 * SUM(nas_min) / SUM(flights) nas, COUNT(*) months
     FROM otp_airport_month WHERE airport = ? AND dir = 'arr' AND year * 100 + month BETWEEN ? AND ?` +
      mine.map(() => " AND year * 100 + month NOT BETWEEN ? AND ?").join(""),
    [airport, from, to, ...mine.flatMap((e) => [e.from, e.to])],
  );
  const some = !!r && r.months > 0 && r.pct !== null && r.nas !== null;
  return some ? { events: mine, months: r.months, arrDelayPct: r.pct!, nasPerArr: r.nas! } : { events: mine, months: 0 };
}

export async function loadMetrics(
  data: DataStore,
  context: ContextRow[] = SEED_CONTEXT,
  events: DelayEvent[] = DELAY_EVENTS,
): Promise<MetricsRow[]> {
  const rows = await cachedAll<SqlRow>(data, "airport_metrics", "SELECT m.*, a.name AS name, a.state AS state, a.lat AS lat, a.lon AS lon FROM airport_metrics m JOIN airport a ON a.iata = m.iata ORDER BY m.iata");
  // The delay window is the one the 12-month figures were built on (delay_12m). Airports with an event get the outside-event figures the scorer reads.
  const windows = await cachedAll<{ airport: string; window_from: number; window_to: number }>(data, "delay_windows", "SELECT airport, window_from, window_to FROM delay_12m WHERE dir = 'arr'");
  const outside = new Map<string, Pick<AirportMetrics, "monthsOutsideEvent" | "arrDelayPctOutsideEvent" | "nasPerArrOutsideEvent">>();
  for (const iata of new Set(events.map((e) => e.iata))) {
    const w = windows.find((x) => x.airport === iata);
    const o = w && (await delayOutsideEvents(data, iata, w.window_from, w.window_to, events));
    if (o) outside.set(iata, { monthsOutsideEvent: o.months, arrDelayPctOutsideEvent: o.arrDelayPct, nasPerArrOutsideEvent: o.nasPerArr });
  }
  const inputs = Object.values(PARTS).flat();
  return rows.map((r) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(r)) if (v !== null && !k.startsWith("pct_")) out[k] = v;
    const pct = Object.fromEntries(inputs.map((k) => [k, r[`pct_${k}`]]).filter(([, v]) => v !== null && v !== undefined));
    return { ...out, ...outside.get(r.iata as string), pct, ...factsFor(context, r.iata as string) } as unknown as MetricsRow;
  });
}
