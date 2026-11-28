import type { ToolResult } from "./agent.js";

// Data mode: no model could explain the data, so the code writes a few plain lines from the tool results.
// The page draws the tables from the same results; this text is only the short version.

const MAX_LINES = 8;
const n = (x: unknown) => (typeof x === "number" ? x.toLocaleString("en-US") : "n/a");

type Obj = Record<string, any>;

const HUBS: Record<string, string> = { L: "large hub", M: "medium hub", S: "small hub", N: "non-hub" };
const byScore = (rows: Obj[]) => [...rows].sort((a, b) => (b.score ?? -1) - (a.score ?? -1));

const LINES: Record<string, (r: Obj) => string[]> = {
  lookup_airport: (r) =>
    (r.matches ?? [])
      .slice(0, 3)
      .map((a: Obj) => `- ${a.iata}: ${a.name} (${a.state}), hub class ${a.hub ?? "n/a"}, ${n(a.enpl_2025)} boardings in 2025`),
  score_airports: (r) =>
    (r.sortBy === "score" ? byScore(r.rows ?? []) : (r.rows ?? []))
      .slice(0, 3)
      .map((a: Obj) => `- ${a.iata} (${HUBS[a.hub] ?? a.hub}): score ${a.score ?? "n/a"}, ${a.verdict}`),
  get_delay_stats: (r) =>
    (r.airports ?? []).map(
      (a: Obj) => `- ${a.airport}: ${n(a.dep?.del15Pct)}% of departures 15+ minutes late, ${n(a.dep?.cancelPct)}% cancelled (${a.window})`,
    ),
  get_route_mix: (r) => [`- ${r.airport}: ${n(r.sharePct)}% of departures are ${n(r.thresholdMi)}+ miles (${r.year})`],
  calculate: (r) => [`- ${n(r.a)} ${r.op} ${n(r.b)} = ${n(r.result)}`],
  get_unmet_demand_proxies: (r) => [`- ${r.airport}: unmet demand ${r.range}; load factor ${n(r.fullness?.loadFactorPct)}%`],
};

/** At most 8 plain lines, no JSON. */
export function dataSummary(results: ToolResult[]): string {
  const once = new Map(results.map((t) => [`${t.name} ${JSON.stringify(t.input)}`, t])); // two attempts may fetch the same data
  const lines = [...once.values()].flatMap((t) => LINES[t.name]?.(t.result) ?? [`- ${t.name}: data found, see the table`]);
  return lines.slice(0, MAX_LINES).join("\n");
}
