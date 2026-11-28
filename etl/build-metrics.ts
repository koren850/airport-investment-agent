// Add table airport_metrics (one row per hub airport) to data/serving.sqlite. Run after build-serving.ts.
// Reads the serving DB plus the snapshot (2019 and pre-2019 history are not shipped to the Worker).
// Percentiles are fixed here, inside each hub class, so the runtime only does weighted sums.
import { DatabaseSync } from "node:sqlite";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { toPercentiles, type RawMetrics } from "../src/core/scoring/score.js";
import { PARTS, type Hub } from "../src/core/scoring/config.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const db = new DatabaseSync(resolve(ROOT, "data/serving.sqlite"));
db.exec(`ATTACH DATABASE '${resolve(ROOT, "data/snapshot.sqlite")}' AS snap`);

type Row = Record<string, number | string | null>;
const rows = (sql: string) => db.prepare(sql).all() as Row[];
const byAirport = (sql: string, key = "iata") => new Map(rows(sql).map((r) => [r[key] as string, r]));
const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : undefined);
const cagr = (to?: number, from?: number, years = 1) => (to && from && to > 0 && from > 0 ? (to / from) ** (1 / years) - 1 : undefined);

// BTS-coded snapshot tables use only the PBI -> DJT alias (same rule as build-serving.ts)
const bts = (c: string) => `COALESCE((SELECT iata FROM main.airport_alias WHERE alias=${c} AND scope='bts'),${c})`;
const faa = (c: string) => `COALESCE((SELECT iata FROM main.airport_alias WHERE alias=${c} AND scope='faa'),${c})`;

const hubs = rows("SELECT iata, hub_class AS hub, longest_runway_ft FROM main.airport WHERE hub_class IS NOT NULL");
const yearOf = (y: number) => byAirport(`SELECT locid iata, enplanements v FROM main.enplanements_cy WHERE year = ${y}`);
const [e19, e23, e25] = [2019, 2023, 2025].map(yearOf) as [Map<string, Row>, Map<string, Row>, Map<string, Row>];
const taf = (fy: number) => byAirport(`SELECT locid iata, enpl_total v FROM main.taf_year WHERE fy = ${fy}`);
const [taf25, taf35] = [taf(2025), taf(2035)] as const;
// peak = highest year in BOTH series: TAF FY2010-2024 (history from the snapshot) and FAA CY2018-2024
const peak = byAirport(`SELECT iata, MAX(v) v FROM (
  SELECT ${faa("locid")} iata, SUM(total + intl_us_flag + intl_foreign_flag) v FROM snap.taf_enplanements WHERE fy BETWEEN 2010 AND 2024 GROUP BY 1, fy
  UNION ALL SELECT locid, enplanements FROM main.enplanements_cy WHERE year BETWEEN 2018 AND 2024) GROUP BY iata`);
const f25 = byAirport(
  `SELECT origin iata, SUM(departures) deps, SUM(seats) seats, SUM(passengers) pax FROM main.t100_route_year WHERE class='F' GROUP BY 1`,
);
const f19 = byAirport(
  `SELECT ${bts("origin")} iata, SUM(departures) deps, SUM(seats) seats FROM snap.t100_route_year WHERE class='F' AND year=2019 GROUP BY 1`,
);
const carrier = byAirport(
  `SELECT origin iata, MAX(s) top, SUM(s) total FROM (SELECT origin, carrier, SUM(seats) s FROM main.t100_carrier_year WHERE class='F' GROUP BY 1, 2) GROUP BY 1`,
);
const cargo = byAirport(
  `SELECT origin iata, SUM(CASE WHEN class IN ('G','P') THEN departures END) * 1.0 / SUM(departures) v FROM main.t100_distance_band WHERE year=2025 GROUP BY 1`,
);
const month = byAirport(`SELECT airport iata, MAX(passengers) * 12.0 / SUM(passengers) v FROM main.t100_airport_month
  WHERE month > (SELECT strftime('%Y-%m', MAX(month) || '-01', '-12 months') FROM main.t100_airport_month) GROUP BY 1`);
const delay = (dir: string) =>
  byAirport(`SELECT airport iata, del15_pct, nas_min_per_flight nas, avg_taxi_min taxi FROM main.delay_12m WHERE dir='${dir}'`);
const [dep, arr] = [delay("dep"), delay("arr")];
// commercial operations FY2024 per open runway of 5,000 ft or more (congestion index input)
const ops =
  byAirport(`SELECT t.locid iata, t.ops_commercial * 1.0 / NULLIF((SELECT COUNT(*) FROM snap.runway r WHERE r.iata = t.locid AND COALESCE(r.closed,0)=0 AND r.length_ft >= 5000), 0) v
  FROM main.taf_year t WHERE t.fy = 2024`);

const raw: (RawMetrics & Record<string, unknown>)[] = hubs.map((h) => {
  const i = h.iata as string;
  const n = (m: Map<string, Row>, k = "v") => num(m.get(i)?.[k]);
  const [y25, y19] = [f25.get(i), f19.get(i)]; // class F, 2025 and 2019
  const gauge = (r?: Row) => (num(r?.deps) ? (r!.seats as number) / (r!.deps as number) : undefined);
  const enpl = n(e25);
  return {
    iata: i,
    hub: h.hub as Hub,
    enpl,
    e2019: n(e19),
    cagr19: cagr(enpl, n(e19), 6),
    cagr2y: cagr(enpl, n(e23), 2),
    tafCagr: cagr(n(taf35), n(taf25), 10),
    addedEnplanements: n(taf35) !== undefined && n(taf25) !== undefined ? n(taf35)! - n(taf25)! : undefined,
    loadFactor: num(y25?.seats) ? (y25!.pax as number) / (y25!.seats as number) : undefined,
    upgauge: gauge(y25) && gauge(y19) ? gauge(y25)! / gauge(y19)! - 1 : undefined,
    peakRatio: enpl && n(peak) ? enpl / n(peak)! : undefined,
    topShare: num(carrier.get(i)?.total) ? (carrier.get(i)!.top as number) / (carrier.get(i)!.total as number) : undefined,
    arrDelayPct: num(arr.get(i)?.del15_pct) === undefined ? undefined : (arr.get(i)!.del15_pct as number) / 100,
    nasPerArr: n(arr, "nas"),
    depDelayPct: n(dep, "del15_pct"),
    taxiOutMin: n(dep, "taxi"),
    opsPerRunway: n(ops),
    maxRunwayFt: num(h.longest_runway_ft),
    peakMonthFactor: n(month),
    cargoShare: n(cargo),
    dep19: num(y19?.deps),
    dep25: num(y25?.deps),
    seats19: num(y19?.seats),
    seats25: num(y25?.seats),
  };
});

const scored = toPercentiles(raw);
const cols = Object.keys(raw[0]!).filter((k) => k !== "iata" && k !== "hub");
const pctKeys = Object.values(PARTS).flat();
db.exec("DROP TABLE IF EXISTS main.airport_metrics");
db.exec(`CREATE TABLE main.airport_metrics (iata TEXT PRIMARY KEY, hub TEXT NOT NULL,
  ${[...cols, ...pctKeys.map((k) => `pct_${k}`)].map((c) => `${c} REAL`).join(", ")})`);
const ins = db.prepare(`INSERT INTO main.airport_metrics VALUES (${"?,".repeat(cols.length + pctKeys.length + 1)}?)`);
const orNull = (x: unknown) => (x === undefined ? null : (x as number));
db.exec("BEGIN");
for (const [k, s] of scored.entries())
  ins.run(s.iata, s.hub, ...cols.map((c) => orNull(raw[k]![c])), ...pctKeys.map((c) => orNull(s.pct[c])));
db.exec("COMMIT");
db.prepare("INSERT OR REPLACE INTO main.table_meta VALUES (?,?,?,?,?,?)").run(
  "airport_metrics",
  "Scoring inputs and percentiles inside each FAA hub class, one row per hub airport",
  "faa_enplanements_cy%,taf_%,t100_%,otp_20%",
  "https://taf.faa.gov/Downloads/APO100_TAF_Final_2025.zip",
  "CY2025; OTP Oct 2025 - Sep 2026",
  "pct_* = mid-rank percentile among same-class airports (needs 5 peers; carrier share inverted). Growth rates under 50,000 boardings are left empty. arrDelayPct is a fraction.",
);

console.log(`airport_metrics: ${scored.length} rows`);
for (const k of [...pctKeys, "arrDelayPct", "opsPerRunway", "peakMonthFactor", "cargoShare"]) {
  const have = (h: string) => raw.filter((r) => r.hub === h && num(r[k]) !== undefined).length;
  console.log(`  ${k.padEnd(16)} L ${have("L")}  M ${have("M")}  S ${have("S")}  N ${have("N")}`);
}
