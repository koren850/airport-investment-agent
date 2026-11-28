import { cachedAll } from "./cache.js";
import { factsFor, SEED_CONTEXT, type ContextRow } from "./context.js";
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

export async function loadMetrics(data: DataStore, context: ContextRow[] = SEED_CONTEXT): Promise<MetricsRow[]> {
  const rows = await cachedAll<SqlRow>(data, "airport_metrics", "SELECT m.*, a.name AS name, a.state AS state, a.lat AS lat, a.lon AS lon FROM airport_metrics m JOIN airport a ON a.iata = m.iata ORDER BY m.iata");
  const inputs = Object.values(PARTS).flat();
  return rows.map((r) => {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(r)) if (v !== null && !k.startsWith("pct_")) out[k] = v;
    const pct = Object.fromEntries(inputs.map((k) => [k, r[`pct_${k}`]]).filter(([, v]) => v !== null && v !== undefined));
    return { ...out, pct, ...factsFor(context, r.iata as string) } as unknown as MetricsRow;
  });
}
