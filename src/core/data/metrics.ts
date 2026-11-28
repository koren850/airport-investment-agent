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

/**
 * Arrival delay rate and NAS minutes per arrival on the months of the 12-month window that lie outside each known temporary event.
 * The scorer applies the airside flag only if its test also holds on these (score.ts). Unrounded, like arrDelayPct and nasPerArr.
 */
async function outsideEvents(data: DataStore, events: DelayEvent[]) {
  const out = new Map<string, { arrDelayPctOutsideEvent: number; nasPerArrOutsideEvent: number }>();
  for (const e of events) {
    const [r] = await cachedAll<{ pct: number | null; nas: number | null }>(
      data,
      "delay_outside_event",
      `SELECT 1.0 * SUM(m.del15) / (SUM(m.flights) - SUM(m.cancelled)) pct, 1.0 * SUM(m.nas_min) / SUM(m.flights) nas
       FROM otp_airport_month m JOIN delay_12m w ON w.airport = m.airport AND w.dir = m.dir
       WHERE m.airport = ? AND m.dir = 'arr' AND m.year * 100 + m.month BETWEEN w.window_from AND w.window_to
         AND m.year * 100 + m.month NOT BETWEEN ? AND ?`,
      [e.iata, e.from, e.to],
    );
    if (r && r.pct !== null && r.nas !== null) out.set(e.iata, { arrDelayPctOutsideEvent: r.pct, nasPerArrOutsideEvent: r.nas });
  }
  return out;
}

export async function loadMetrics(
  data: DataStore,
  context: ContextRow[] = SEED_CONTEXT,
  events: DelayEvent[] = DELAY_EVENTS,
): Promise<MetricsRow[]> {
  const rows = await cachedAll<SqlRow>(data, "airport_metrics", "SELECT m.*, a.name AS name, a.state AS state, a.lat AS lat, a.lon AS lon FROM airport_metrics m JOIN airport a ON a.iata = m.iata ORDER BY m.iata");
  const outside = await outsideEvents(data, events);
  const inputs = Object.values(PARTS).flat();
  return rows.map((r) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(r)) if (v !== null && !k.startsWith("pct_")) out[k] = v;
    const pct = Object.fromEntries(inputs.map((k) => [k, r[`pct_${k}`]]).filter(([, v]) => v !== null && v !== undefined));
    return { ...out, ...outside.get(r.iata as string), pct, ...factsFor(context, r.iata as string) } as unknown as MetricsRow;
  });
}
