// Add table airport_metrics (one row per hub airport) to data/serving.sqlite. Run after build-serving.ts.
// Reads the serving DB plus the snapshot (2019 and pre-2019 history are not shipped to the Worker).
// Percentiles are fixed here, inside each hub class, so the runtime only does weighted sums.
import { DatabaseSync } from "node:sqlite";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { toPercentiles, type RawMetrics } from "../src/core/scoring/score.js";
import { DATA_YEAR, OTP_WINDOW_LABEL } from "../src/core/data/period.js";
import { PARTS, type Hub } from "../src/core/scoring/config.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const db = new DatabaseSync(resolve(ROOT, "data/serving.sqlite"));
db.exec(`ATTACH DATABASE '${resolve(ROOT, "data/snapshot.sqlite")}' AS snap`);

// ---- 1. read: one Map per source, keyed by airport ---------------------------------------------------
type SqlRow = Record<string, number | string | null>;
const rows = (sql: string) => db.prepare(sql).all() as SqlRow[];
const byAirport = (sql: string) => new Map(rows(sql).map((r) => [r.iata as string, r]));
const num = (x: unknown) => (typeof x === "number" && Number.isFinite(x) ? x : undefined);

// BTS-coded snapshot tables use only the PBI -> DJT alias (same rule as build-serving.ts)
const bts = (c: string) => `COALESCE((SELECT iata FROM main.airport_alias WHERE alias=${c} AND scope='bts'),${c})`;
const faa = (c: string) => `COALESCE((SELECT iata FROM main.airport_alias WHERE alias=${c} AND scope='faa'),${c})`;

const hubs = rows("SELECT iata, hub_class AS hub, longest_runway_ft FROM main.airport WHERE hub_class IS NOT NULL");
const boardings = (year: number) => byAirport(`SELECT locid iata, enplanements v FROM main.enplanements_cy WHERE year = ${year}`);
const forecast = (fy: number) => byAirport(`SELECT locid iata, enpl_total v FROM main.taf_year WHERE fy = ${fy}`);
const delays = (dir: "dep" | "arr") =>
  byAirport(`SELECT airport iata, del15_pct, nas_min_per_flight nas, avg_taxi_min taxi FROM main.delay_12m WHERE dir='${dir}'`);

// Every input the metrics need, read once: one Map per source, keyed by airport code.
const source = {
  boardings2019: boardings(2019),
  boardings2023: boardings(2023),
  boardingsNow: boardings(DATA_YEAR),
  forecast2025: forecast(2025),
  forecast2035: forecast(2035),
  // highest year in BOTH series: TAF FY2010-2024 (history from the snapshot) and FAA CY2018-2024
  peakBoardings: byAirport(`SELECT iata, MAX(v) v FROM (
    SELECT ${faa("locid")} iata, SUM(total + intl_us_flag + intl_foreign_flag) v FROM snap.taf_enplanements WHERE fy BETWEEN 2010 AND 2024 GROUP BY 1, fy
    UNION ALL SELECT locid, enplanements FROM main.enplanements_cy WHERE year BETWEEN 2018 AND 2024) GROUP BY iata`),
  // scheduled passenger flights (class F), the data year and 2019
  flightsNow: byAirport(
    `SELECT origin iata, SUM(departures) deps, SUM(seats) seats, SUM(passengers) pax FROM main.t100_route_year WHERE class='F' GROUP BY 1`,
  ),
  flights2019: byAirport(
    `SELECT ${bts("origin")} iata, SUM(departures) deps, SUM(seats) seats FROM snap.t100_route_year WHERE class='F' AND year=2019 GROUP BY 1`,
  ),
  // seats of the largest airline and of all airlines
  carrierSeats: byAirport(
    `SELECT origin iata, MAX(s) top, SUM(s) total FROM (SELECT origin, carrier, SUM(seats) s FROM main.t100_carrier_year WHERE class='F' GROUP BY 1, 2) GROUP BY 1`,
  ),
  // all-cargo departures (classes G, P) as a share of all departures
  cargoShare: byAirport(
    `SELECT origin iata, SUM(CASE WHEN class IN ('G','P') THEN departures END) * 1.0 / SUM(departures) v FROM main.t100_distance_band WHERE year=${DATA_YEAR} GROUP BY 1`,
  ),
  // busiest month / average month, over the last 12 months of the monthly table
  peakMonthFactor: byAirport(`SELECT airport iata, MAX(passengers) * 12.0 / SUM(passengers) v FROM main.t100_airport_month
    WHERE month > (SELECT strftime('%Y-%m', MAX(month) || '-01', '-12 months') FROM main.t100_airport_month) GROUP BY 1`),
  departureDelays: delays("dep"),
  arrivalDelays: delays("arr"),
  // commercial operations FY2024 per open runway of 5,000 ft or more (congestion index input)
  opsPerRunway: byAirport(`SELECT t.locid iata, t.ops_commercial * 1.0 / NULLIF(
      (SELECT COUNT(*) FROM snap.runway r WHERE r.iata = t.locid AND COALESCE(r.closed,0)=0 AND r.length_ft >= 5000), 0) v
    FROM main.taf_year t WHERE t.fy = 2024`),
};

// ---- 2. compute: one row of raw metrics per hub airport ---------------------------------------------
/** The stored columns: the scorer's inputs plus the figures only the tools read. */
interface MetricsRecord extends RawMetrics {
  e2019?: number; // boardings in 2019
  depDelayPct?: number; // percent
  taxiOutMin?: number;
  opsPerRunway?: number;
  dep19?: number;
  dep25?: number;
  seats19?: number;
  seats25?: number;
}

/** Compound growth per year; undefined unless both ends are above 0. */
const cagr = (to?: number, from?: number, years = 1) => (to && from && to > 0 && from > 0 ? (to / from) ** (1 / years) - 1 : undefined);
/** a / b; undefined when either is missing or b is 0. */
const ratio = (a?: number, b?: number) => (a !== undefined && b ? a / b : undefined);

/**
 * The raw metrics of one hub airport, from the maps in `source`. A value that cannot be computed is undefined (stored as NULL), never 0.
 * Every key is listed on every row: the table's columns are taken from the keys of the first row (see step 3).
 */
function metricsOf(hub: SqlRow): MetricsRecord {
  const iata = hub.iata as string;
  const value = (m: Map<string, SqlRow>, column = "v") => num(m.get(iata)?.[column]);
  const enpl = value(source.boardingsNow);
  const e2019 = value(source.boardings2019);
  const [taf25, taf35] = [value(source.forecast2025), value(source.forecast2035)];
  const now = { deps: value(source.flightsNow, "deps"), seats: value(source.flightsNow, "seats"), pax: value(source.flightsNow, "pax") };
  const y2019 = { deps: value(source.flights2019, "deps"), seats: value(source.flights2019, "seats") };
  const seatsPerDeparture = { now: ratio(now.seats, now.deps), y2019: ratio(y2019.seats, y2019.deps) };
  const arrDelayPct = value(source.arrivalDelays, "del15_pct");
  return {
    iata,
    hub: hub.hub as Hub,
    enpl,
    e2019,
    cagr19: cagr(enpl, e2019, DATA_YEAR - 2019),
    cagr2y: cagr(enpl, value(source.boardings2023), DATA_YEAR - 2023),
    tafCagr: cagr(taf35, taf25, 10),
    addedEnplanements: taf35 !== undefined && taf25 !== undefined ? taf35 - taf25 : undefined,
    loadFactor: now.seats ? ratio(now.pax, now.seats) : undefined,
    upgauge: seatsPerDeparture.now && seatsPerDeparture.y2019 ? seatsPerDeparture.now / seatsPerDeparture.y2019 - 1 : undefined,
    peakRatio: enpl ? ratio(enpl, value(source.peakBoardings)) : undefined,
    topShare: ratio(value(source.carrierSeats, "top"), value(source.carrierSeats, "total")),
    arrDelayRate: arrDelayPct === undefined ? undefined : arrDelayPct / 100,
    nasPerArr: value(source.arrivalDelays, "nas"),
    depDelayPct: value(source.departureDelays, "del15_pct"),
    taxiOutMin: value(source.departureDelays, "taxi"),
    opsPerRunway: value(source.opsPerRunway),
    maxRunwayFt: num(hub.longest_runway_ft),
    peakMonthFactor: value(source.peakMonthFactor),
    cargoShare: value(source.cargoShare),
    dep19: y2019.deps,
    dep25: now.deps,
    seats19: y2019.seats,
    seats25: now.seats,
  };
}

// toPercentiles returns the cleaned rows: growth rates under 50,000 boardings are removed, and what is stored is what was ranked.
const scored = toPercentiles(hubs.map(metricsOf));

// ---- 3. write ----------------------------------------------------------------------------------------
// The columns are the keys of the first row, so metricsOf must list every key on every row (undefined when a value is missing).
const valueColumns = (Object.keys(scored[0]!) as (keyof MetricsRecord | "pct")[]).filter((k) => k !== "iata" && k !== "hub" && k !== "pct");
const inputs = Object.values(PARTS).flat();
const columns = [...valueColumns, ...inputs.map((k) => `pct_${k}`)];
db.exec("DROP TABLE IF EXISTS main.airport_metrics");
db.exec(`CREATE TABLE main.airport_metrics (iata TEXT PRIMARY KEY, hub TEXT NOT NULL, ${columns.map((c) => `${c} REAL`).join(", ")})`);
const insert = db.prepare(`INSERT INTO main.airport_metrics VALUES (?, ?, ${columns.map(() => "?").join(", ")})`);
const orNull = (x: number | string | undefined) => (x === undefined ? null : (x as number));
db.exec("BEGIN");
for (const s of scored) insert.run(s.iata, s.hub, ...valueColumns.map((c) => orNull(s[c])), ...inputs.map((k) => orNull(s.pct[k])));
db.exec("COMMIT");
db.prepare("INSERT OR REPLACE INTO main.table_meta VALUES (?,?,?,?,?,?)").run(
  "airport_metrics",
  "Scoring inputs and percentiles inside each FAA hub class, one row per hub airport",
  "faa_enplanements_cy%,taf_%,t100_%,otp_20%",
  "https://github.com/koren850/airport-investment-agent/blob/main/etl/build-metrics.ts", // computed here from the sources above: no download of its own
  `CY${DATA_YEAR}; OTP ${OTP_WINDOW_LABEL}`,
  "pct_* = mid-rank percentile among same-class airports (needs 5 peers; carrier share inverted). " +
    "Growth rates under 50,000 boardings are left empty. arrDelayRate is a fraction; depDelayPct is a percent.",
);

console.log(`airport_metrics: ${scored.length} rows`);
for (const k of [...inputs, "arrDelayRate", "opsPerRunway", "peakMonthFactor", "cargoShare"] as const) {
  const have = (h: Hub) => scored.filter((r) => r.hub === h && num(r[k]) !== undefined).length;
  console.log(`  ${k.padEnd(16)} L ${have("L")}  M ${have("M")}  S ${have("S")}  N ${have("N")}`);
}
