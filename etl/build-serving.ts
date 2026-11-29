// Build data/serving.sqlite (slim copy that goes to D1) from data/snapshot.sqlite.
// Run: npx tsx etl/build-serving.ts
//
// Direction matters: the NEW file is the main (writable) database and the snapshot is ATTACHed,
// because a connection opened read-only cannot create the attached file.
// The snapshot is never written. Plain tables (Workers Paid); WITHOUT ROWID only matters on Free.
import { DatabaseSync } from "node:sqlite";
import { existsSync, mkdirSync, rmSync, statSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { DATA_YEAR, OTP_WINDOW, OTP_WINDOW_LABEL } from "../src/core/data/period.js";
import { HUB_COORDS } from "./hubCoords.js";

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), "..");
const SNAP = resolve(ROOT, "data/snapshot.sqlite");
const OUT = resolve(ROOT, "data/serving.sqlite");

// Definitions used by the queries below. The data year and the on-time window come from src/core/data/period.ts,
// the same values the tools describe; test/golden.ts repeats the window for the hand-checked rows.
const T100_FROM_MONTH = `${DATA_YEAR - 1}-01`;
const THRESHOLDS = [2000, 2500, 3000] as const;
const OTP_MONTHS = 12; // delay_12m is a 12-month aggregate: the window must hold exactly this many months
const OTP_LAST_MONTH = { year: Math.floor(OTP_WINDOW.to / 100), month: String(OTP_WINDOW.to % 100).padStart(2, "0") };

// Alias scope. FAA-coded tables (enplanements_cy, taf_*) use the FAA map.
// BTS-coded tables (T-100, OTP) use only PBI -> DJT: T-100 "BVU" is Beluga, Alaska, not Boulder City.
// The FAA pairs are derived, not typed from memory: a hub code (CY2025, class L/M/S/N) that is not an
// airport.iata but equals exactly one airport.local_code. Two manual pairs are added by hand (PBI and GSN).
const MANUAL_FAA: [string, string][] = [
  ["PBI", "DJT"],
  ["GSN", "SPN"],
];
const MANUAL_BTS: [string, string][] = [["PBI", "DJT"]];

if (!existsSync(SNAP)) {
  console.error(`missing ${SNAP}: run npm run data:fetch first`);
  process.exit(1);
}
mkdirSync(dirname(OUT), { recursive: true });
for (const ext of ["", "-wal", "-shm", "-journal"]) rmSync(OUT + ext, { force: true });

const db = new DatabaseSync(OUT);
db.exec("PRAGMA journal_mode=DELETE");
try {
  db.exec(`ATTACH DATABASE 'file:${SNAP}?mode=ro' AS snap`);
} catch {
  db.exec(`ATTACH DATABASE '${SNAP}' AS snap`); // URI filenames off: plain attach, we never write to snap
}

// one: the first row of a query. all: every row. count: the number of rows of a table in the new database.
const one = <T = Record<string, unknown>>(sql: string): T => db.prepare(sql).get() as T;
const all = <T = Record<string, unknown>>(sql: string): T[] => db.prepare(sql).all() as T[];
const count = (t: string) => one<{ n: number }>(`SELECT COUNT(*) n FROM main.${t}`).n;

db.exec("BEGIN");

// ---- 1. alias maps -------------------------------------------------------------------------------
db.exec(`
CREATE TABLE airport_alias (alias TEXT NOT NULL, iata TEXT NOT NULL, scope TEXT NOT NULL, note TEXT, PRIMARY KEY (alias, scope));
INSERT INTO airport_alias (alias, iata, scope, note)
  SELECT e.locid, a.iata, 'faa', 'FAA id -> IATA via airport.local_code'
  FROM snap.enplanements_cy e
  JOIN snap.airport a ON a.local_code = e.locid AND a.iata <> e.locid
  WHERE e.year = ${DATA_YEAR} AND e.hub IN ('L','M','S','N')
    AND e.locid NOT IN (SELECT iata FROM snap.airport)
  GROUP BY e.locid HAVING COUNT(DISTINCT a.iata) = 1;
`);
const ins = db.prepare("INSERT OR REPLACE INTO airport_alias VALUES (?,?,?,?)");
for (const [a, i] of MANUAL_FAA) ins.run(a, i, "faa", "manual");
for (const [a, i] of MANUAL_BTS) ins.run(a, i, "bts", "manual: renamed airport");
// guard: never alias a code that is itself an airport.iata (1 collision exists upstream: BFK / BKF)
db.exec(`DELETE FROM airport_alias WHERE alias IN (SELECT iata FROM snap.airport) AND alias <> 'PBI'`);

// canonical code expressions
const faa = (c: string) => `COALESCE((SELECT iata FROM main.airport_alias WHERE alias=${c} AND scope='faa'),${c})`;
const bts = (c: string) => `COALESCE((SELECT iata FROM main.airport_alias WHERE alias=${c} AND scope='bts'),${c})`;

// ---- 2. hub set (402 airports with FAA hub class L/M/S/N in the data year) --------------------------------
db.exec(`
CREATE TEMP TABLE hub AS
  SELECT ${faa("locid")} AS iata, hub AS hub_class FROM snap.enplanements_cy
  WHERE year = ${DATA_YEAR} AND hub IN ('L','M','S','N') GROUP BY 1;
CREATE UNIQUE INDEX temp.hub_i ON hub(iata);
`);

// ---- 3. enplanements_cy (hub, CY2018-2025; keeps the from_file = 1 row on alias collisions) ---------
db.exec(`
CREATE TABLE enplanements_cy (
  locid TEXT NOT NULL, year INT NOT NULL, enplanements INT, hub TEXT, state TEXT, city TEXT, name TEXT, from_file INT,
  PRIMARY KEY (locid, year));
INSERT INTO enplanements_cy
SELECT c, year, enplanements, hub, state, city, name, from_file FROM (
  SELECT ${faa("locid")} AS c, e.*, ROW_NUMBER() OVER (PARTITION BY ${faa("locid")}, e.year ORDER BY e.from_file DESC) rn
  FROM snap.enplanements_cy e WHERE e.year BETWEEN 2018 AND ${DATA_YEAR})
WHERE rn = 1 AND c IN (SELECT iata FROM hub);
`);

// ---- 4. airport (all snapshot airports + hub airports with no OurAirports row) ----------------------
db.exec(`
CREATE TABLE airport (
  iata TEXT PRIMARY KEY, ident TEXT, icao TEXT, local_code TEXT, name TEXT, type TEXT, state TEXT, municipality TEXT,
  lat REAL, lon REAL, elevation_ft INT, scheduled_service INT,
  runway_count INT, longest_runway_ft INT, hub_class TEXT, enpl_2025 INT, in_ourairports INT NOT NULL);
INSERT INTO airport
SELECT a.iata, a.ident, a.icao, a.local_code, a.name, a.type, a.state, a.municipality, a.lat, a.lon, a.elevation_ft, a.scheduled_service,
  (SELECT COUNT(*) FROM snap.runway r WHERE r.iata = a.iata AND COALESCE(r.closed,0) = 0),
  (SELECT MAX(r.length_ft) FROM snap.runway r WHERE r.iata = a.iata AND COALESCE(r.closed,0) = 0),
  h.hub_class, (SELECT enplanements FROM main.enplanements_cy e WHERE e.locid = a.iata AND e.year = ${DATA_YEAR}), 1
FROM snap.airport a LEFT JOIN hub h ON h.iata = a.iata;
INSERT INTO airport (iata, name, type, state, municipality, hub_class, enpl_2025, in_ourairports)
SELECT e.locid, e.name, 'hub_without_ourairports_row', e.state, e.city, h.hub_class, e.enplanements, 0
FROM main.enplanements_cy e JOIN hub h ON h.iata = e.locid
WHERE e.year = ${DATA_YEAR} AND e.locid NOT IN (SELECT iata FROM snap.airport);
CREATE INDEX airport_hub ON airport(hub_class, enpl_2025);
CREATE INDEX airport_state ON airport(state);
CREATE INDEX airport_local ON airport(local_code);
`);
// hub airports without an OurAirports row: coordinates from the hand table
const setCoords = db.prepare("UPDATE airport SET lat = ?, lon = ? WHERE iata = ? AND lat IS NULL");
for (const [iata, c] of Object.entries(HUB_COORDS)) setCoords.run(c.lat, c.lon, iata);

// ---- 5. taf_year (hub, FY2019-2035). enpl_total = total + intl_us_flag + intl_foreign_flag ------------
// scenario 0 (history to FY2024) and 1 (forecast from FY2025) never overlap, so the column is dropped.
const overlap = one<{ n: number }>(
  `SELECT COUNT(*) n FROM (SELECT locid, fy FROM snap.taf_enplanements GROUP BY 1,2 HAVING COUNT(*) > 1)`,
).n;
if (overlap) throw new Error(`taf_enplanements has ${overlap} (locid, fy) pairs in both scenarios`);
db.exec(`
CREATE TABLE taf_year (
  locid TEXT NOT NULL, fy INT NOT NULL, enpl_total INT, ops_total INT, ops_commercial INT, is_forecast INT NOT NULL,
  PRIMARY KEY (locid, fy));
INSERT INTO taf_year
SELECT c, fy, SUM(enpl), SUM(ops), SUM(opsc), MAX(fc) FROM (
  SELECT ${faa("locid")} AS c, fy, total + intl_us_flag + intl_foreign_flag AS enpl, NULL AS ops, NULL AS opsc, scenario AS fc
    FROM snap.taf_enplanements WHERE fy BETWEEN 2019 AND 2035
  UNION ALL
  SELECT ${faa("locid")}, fy, NULL, total, itn_air_carrier + itn_air_taxi, scenario
    FROM snap.taf_operations WHERE fy BETWEEN 2019 AND 2035)
WHERE c IN (SELECT iata FROM hub) GROUP BY c, fy;
`);

// ---- 6. T-100 ----------------------------------------------------------------------------------------
db.exec(`
CREATE TABLE t100_airport_month (
  airport TEXT NOT NULL, month TEXT NOT NULL, departures INT, passengers INT, seats INT, load_factor REAL, avg_distance_mi REAL,
  freight_lb INT, dom_departures INT, dom_passengers INT, dom_seats INT, intl_out_departures INT, intl_out_seats INT,
  PRIMARY KEY (airport, month));
INSERT INTO t100_airport_month
SELECT ${bts("airport")} AS c, month, SUM(departures), SUM(passengers), SUM(seats),
  CASE WHEN SUM(seats) > 0 THEN ROUND(100.0 * SUM(passengers) / SUM(seats), 1) END,
  CASE WHEN SUM(departures) > 0 THEN SUM(avg_distance_mi * departures) / SUM(departures) END,
  SUM(freight_lb), SUM(dom_departures), SUM(dom_passengers), SUM(dom_seats), SUM(intl_out_departures), SUM(intl_out_seats)
FROM snap.t100_airport_month WHERE month >= '${T100_FROM_MONTH}' AND ${bts("airport")} IN (SELECT iata FROM hub) GROUP BY c, month;

-- distance bands: all classes, 2024 + 2025, hub origins. band = distance/500*500 (so any multiple of 500 mi is exact)
CREATE TABLE t100_distance_band (
  origin TEXT NOT NULL, year INT NOT NULL, class TEXT NOT NULL, src TEXT NOT NULL, band INT NOT NULL, departures INT, passengers INT,
  PRIMARY KEY (origin, year, class, src, band));
INSERT INTO t100_distance_band
SELECT ${bts("origin")} AS c, year, class, src, distance / 500 * 500, SUM(departures), SUM(passengers)
FROM snap.t100_route_year WHERE year IN (${DATA_YEAR - 1}, ${DATA_YEAR}) AND ${bts("origin")} IN (SELECT iata FROM hub)
GROUP BY c, year, class, src, distance / 500 * 500;

-- class F routes, 2025, hub origins (top long-haul destinations; any threshold)
CREATE TABLE t100_route_year (
  src TEXT NOT NULL, year INT NOT NULL, class TEXT NOT NULL, origin TEXT NOT NULL, dest TEXT NOT NULL, distance INT NOT NULL,
  departures INT, seats INT, passengers INT, PRIMARY KEY (origin, year, class, src, dest, distance));
INSERT INTO t100_route_year
SELECT src, year, class, ${bts("origin")} AS o, ${bts("dest")} AS d, distance, SUM(departures), SUM(seats), SUM(passengers)
FROM snap.t100_route_year
WHERE year = ${DATA_YEAR} AND class = 'F' AND departures > 0 AND ${bts("origin")} IN (SELECT iata FROM hub)
GROUP BY src, year, class, o, d, distance;

CREATE TABLE t100_carrier_year (
  origin TEXT NOT NULL, year INT NOT NULL, class TEXT NOT NULL, src TEXT NOT NULL, carrier TEXT NOT NULL,
  departures INT, seats INT, passengers INT, PRIMARY KEY (origin, year, class, src, carrier));
INSERT INTO t100_carrier_year
SELECT ${bts("origin")} AS o, year, class, src, carrier, SUM(departures), SUM(seats), SUM(passengers)
FROM snap.t100_carrier_year WHERE year = ${DATA_YEAR} AND class = 'F' AND ${bts("origin")} IN (SELECT iata FROM hub)
GROUP BY o, year, class, src, carrier;
`);

// route_mix: the long-haul share at 2,000 / 2,500 / 3,000 mi, precomputed from the raw route rows.
// scope 'F' = scheduled passenger class F; 'all' = every class (cargo included). Domestic + international.
const mixRows = THRESHOLDS.flatMap((mi) => [
  `SELECT origin, year, 'F' AS scope, ${mi} AS threshold_mi, SUM(departures) deps,
     SUM(CASE WHEN distance >= ${mi} THEN departures ELSE 0 END) long_deps, SUM(passengers) pax,
     SUM(CASE WHEN distance >= ${mi} THEN passengers ELSE 0 END) long_pax
   FROM main.t100_route_year GROUP BY origin, year`,
  `SELECT ${bts("origin")} AS origin, year, 'all', ${mi}, SUM(departures),
     SUM(CASE WHEN distance >= ${mi} THEN departures ELSE 0 END), SUM(passengers),
     SUM(CASE WHEN distance >= ${mi} THEN passengers ELSE 0 END)
   FROM snap.t100_route_year WHERE year = ${DATA_YEAR} AND departures > 0 AND ${bts("origin")} IN (SELECT iata FROM hub)
   GROUP BY 1, year`, // 1 = the aliased origin; the name alone would mean the raw column
]);
db.exec(`
CREATE TABLE route_mix (
  origin TEXT NOT NULL, year INT NOT NULL, scope TEXT NOT NULL, threshold_mi INT NOT NULL,
  departures INT, long_departures INT, passengers INT, long_passengers INT,
  long_dep_pct REAL, long_pax_pct REAL, PRIMARY KEY (origin, year, scope, threshold_mi));
INSERT INTO route_mix
SELECT origin, year, scope, threshold_mi, deps, long_deps, pax, long_pax,
  CASE WHEN deps > 0 THEN ROUND(100.0 * long_deps / deps, 2) END, CASE WHEN pax > 0 THEN ROUND(100.0 * long_pax / pax, 2) END
FROM (${mixRows.join(" UNION ALL ")}) WHERE deps > 0;
`);

// ---- 7. OTP: monthly rows + the 12-month aggregate -----------------------------------------------------
db.exec(`
CREATE TABLE otp_airport_month (
  airport TEXT NOT NULL, year INT NOT NULL, month INT NOT NULL, dir TEXT NOT NULL,
  flights INT, cancelled INT, diverted INT, del15 INT, delay_sum REAL, delay_n INT, taxi_sum REAL, taxi_n INT,
  carrier_min REAL, weather_min REAL, nas_min REAL, security_min REAL, late_aircraft_min REAL,
  PRIMARY KEY (airport, year, month, dir));
INSERT INTO otp_airport_month
SELECT ${bts("airport")} AS c, year, month, dir, SUM(flights), SUM(cancelled), SUM(diverted), SUM(del15), SUM(delay_sum), SUM(delay_n),
  SUM(taxi_sum), SUM(taxi_n), SUM(carrier_min), SUM(weather_min), SUM(nas_min), SUM(security_min), SUM(late_aircraft_min)
FROM snap.otp_airport_month
WHERE year * 100 + month BETWEEN ${OTP_WINDOW.from} AND ${OTP_WINDOW.to} AND ${bts("airport")} IN (SELECT iata FROM hub)
GROUP BY c, year, month, dir;

-- Delay rate = del15 / (flights - cancelled). Cause minutes exist only for dir = 'arr' (NAS per arrival, never per departure).
CREATE TABLE delay_12m (
  airport TEXT NOT NULL, dir TEXT NOT NULL, window_from INT NOT NULL, window_to INT NOT NULL, months INT,
  flights INT, cancelled INT, del15 INT, cancel_pct REAL, del15_pct REAL, avg_delay_min REAL, avg_taxi_min REAL,
  nas_min_per_flight REAL, late_aircraft_min_per_flight REAL, PRIMARY KEY (airport, dir));
INSERT INTO delay_12m
SELECT airport, dir, ${OTP_WINDOW.from}, ${OTP_WINDOW.to}, COUNT(*), SUM(flights), SUM(cancelled), SUM(del15),
  ROUND(100.0 * SUM(cancelled) / SUM(flights), 2), ROUND(100.0 * SUM(del15) / (SUM(flights) - SUM(cancelled)), 2),
  ROUND(SUM(delay_sum) / NULLIF(SUM(delay_n), 0), 2), ROUND(SUM(taxi_sum) / NULLIF(SUM(taxi_n), 0), 2),
  CASE WHEN dir = 'arr' THEN ROUND(SUM(nas_min) / SUM(flights), 2) END,
  CASE WHEN dir = 'arr' THEN ROUND(SUM(late_aircraft_min) / SUM(flights), 2) END
FROM otp_airport_month GROUP BY airport, dir;
`);
const otpMonths = one<{ n: number }>("SELECT COUNT(DISTINCT year * 100 + month) n FROM main.otp_airport_month").n;
if (otpMonths !== OTP_MONTHS)
  throw new Error(`delay_12m needs ${OTP_MONTHS} months of on-time data in ${OTP_WINDOW_LABEL}; the snapshot has ${otpMonths}`);

// ---- 8. provenance: source_meta + table_meta (feeds assumptions[] and sources[] in every tool) ----------
db.exec(`
CREATE TABLE source_meta (source TEXT PRIMARY KEY, url TEXT, downloaded_at TEXT, data_through TEXT, rows INT, sha256 TEXT, note TEXT);
INSERT INTO source_meta SELECT source, url, downloaded_at, data_through, rows, sha256, note FROM snap.source_meta;

CREATE TABLE table_meta (
  table_name TEXT PRIMARY KEY, description TEXT, source_prefix TEXT, source_url TEXT, data_through TEXT, definition TEXT);
`);
// through: the newest (or oldest) data_through among the sources that match a pattern. urlOf: the URL of the last such source by name.
const through = (like: string, fn: "MAX" | "MIN" = "MAX") =>
  one<{ v: string }>(`SELECT ${fn}(data_through) v FROM main.source_meta WHERE source LIKE '${like}'`).v;
const urlOf = (like: string) =>
  one<{ v: string }>(`SELECT url v FROM main.source_meta WHERE source LIKE '${like}' ORDER BY source DESC LIMIT 1`).v;
// One table_meta row per serving table: name, description, source pattern, source URL, data-through, definition.
const meta: [string, string, string, string, string, string][] = [
  [
    "airport",
    "Airports (OurAirports) + hub airports it lacks; runway count and longest open runway folded in; hub class and CY2025 boardings from FAA",
    "ourairports_%,faa_enplanements_cy2025",
    urlOf("ourairports_airports"),
    through("ourairports_airports"),
    "longest_runway_ft = max length of runways not closed. hub_class = FAA CY2025 L/M/S/N (null = not a hub). enpl_2025 = FAA CY2025 enplanements.",
  ],
  [
    "airport_alias",
    "Code aliases applied while building (FAA ids and the PBI->DJT rename)",
    "ourairports_airports",
    urlOf("ourairports_airports"),
    through("ourairports_airports"),
    "scope faa: FAA-coded tables (enplanements_cy, taf_year). scope bts: T-100 and OTP (only PBI->DJT; BVU in T-100 is Beluga, Alaska). lookup_airport checks aliases too.",
  ],
  [
    "enplanements_cy",
    "FAA commercial-service enplanements, hub airports, CY2018-2025",
    "faa_enplanements_cy%",
    urlOf("faa_enplanements_cy2025"),
    through("faa_enplanements_cy%"),
    "Calendar year. Boardings = enplanements (passengers boarding). On an alias collision the row with from_file = 1 is kept.",
  ],
  [
    "taf_year",
    "FAA Terminal Area Forecast, hub airports, FY2019-2035",
    "taf_%",
    urlOf("taf_enplanements"),
    "FY2024 actual; forecast FY2025-FY2035 (TAF issued 2026-03)",
    "Fiscal year (Oct-Sep), not calendar. enpl_total = total + intl_us_flag + intl_foreign_flag (domestic-only 'total' under-counts international airports). ops_commercial = itn_air_carrier + itn_air_taxi. is_forecast = 1 from FY2025. Added boardings = FY2035 - FY2025.",
  ],
  [
    "t100_airport_month",
    "BTS T-100 monthly summary by origin airport, hub airports, from 2024-01",
    "bts_socrata_r495-tyji",
    urlOf("bts_socrata_r495-tyji"),
    through("bts_socrata_r495-tyji"),
    "All classes incl. cargo; departing passengers. load_factor = passengers / seats, in percent.",
  ],
  [
    "t100_distance_band",
    "BTS T-100 departures and passengers by distance band, hub origins, 2024 and 2025, all classes",
    "t100_%",
    urlOf("t100_GEE_2025"),
    through("t100_%_2025"),
    "band = distance / 500 * 500 (miles). src GEE = domestic, FJE = international. class F = scheduled passenger. Thresholds that are multiples of 500 are exact.",
  ],
  [
    "t100_route_year",
    "BTS T-100 class F routes, hub origins, 2025",
    "t100_%_2025",
    urlOf("t100_GEE_2025"),
    through("t100_%_2025"),
    "Rows with 0 departures removed. Operating carrier, not brand.",
  ],
  [
    "t100_carrier_year",
    "BTS T-100 class F departures and seats by carrier, hub origins, 2025",
    "t100_%_2025",
    urlOf("t100_GEE_2025"),
    through("t100_%_2025"),
    "Operating carrier, not brand: SkyWest flies for United and Delta, so top-carrier share is understated at small airports.",
  ],
  [
    "route_mix",
    "Long-haul share per hub origin at 2,000 / 2,500 / 3,000 miles, 2025",
    "t100_%_2025",
    urlOf("t100_GEE_2025"),
    through("t100_%_2025"),
    "scope F = class F (scheduled passenger), domestic + international; scope all = every class incl. cargo. long = distance >= threshold. Default threshold 2,500 mi (Eurocontrol's 4,000 km); always show all three.",
  ],
  [
    "otp_airport_month",
    "BTS on-time performance by airport, month and direction, hub airports",
    "otp_20%",
    urlOf(`otp_${OTP_LAST_MONTH.year}_${OTP_LAST_MONTH.month}`),
    `${OTP_LAST_MONTH.year}-${OTP_LAST_MONTH.month}`,
    `Window ${OTP_WINDOW_LABEL}. Delay = departure/arrival 15+ min late. Cause minutes (nas_min etc.) exist only for dir = 'arr'.`,
  ],
  [
    "delay_12m",
    `12-month delay aggregate per airport and direction (${OTP_WINDOW_LABEL})`,
    "otp_20%",
    urlOf(`otp_${OTP_LAST_MONTH.year}_${OTP_LAST_MONTH.month}`),
    `${OTP_LAST_MONTH.year}-${OTP_LAST_MONTH.month}`,
    "del15_pct = del15 / (flights - cancelled). nas_min_per_flight = NAS minutes / scheduled arrivals (arr only). Window recorded in window_from / window_to.",
  ],
  ["source_meta", "One row per downloaded source file: URL, download time, data-through, sha256", "", "", "", ""],
];
const im = db.prepare("INSERT INTO table_meta VALUES (?,?,?,?,?,?)");
for (const m of meta) im.run(...m);

db.exec("COMMIT");

// ---- 9. indexes beyond the primary keys, then close cleanly ------------------------------------------------
db.exec(`
CREATE INDEX t100_route_dest ON t100_route_year(dest);
CREATE INDEX taf_year_fy ON taf_year(fy);
CREATE INDEX enpl_year ON enplanements_cy(year, enplanements);
`);
db.exec("DETACH DATABASE snap");
db.exec("PRAGMA journal_mode=DELETE");

// ---- 10. report ----------------------------------------------------------------------------------------------
const tables = all<{ name: string }>("SELECT name FROM main.sqlite_master WHERE type='table' ORDER BY name");
let total = 0;
for (const { name } of tables) {
  const n = count(name);
  total += n;
  console.log(`${name.padEnd(22)} ${String(n).padStart(7)}`);
}
db.exec("VACUUM");
db.close();
const mb = statSync(OUT).size / 1e6;
console.log(`${"TOTAL".padEnd(22)} ${String(total).padStart(7)}   ${mb.toFixed(2)} MB`);
if (total < 55000 || total > 70000) console.warn(`WARNING: ${total} rows is outside the 55,000-70,000 budget`);
if (mb > 10) console.warn("WARNING: serving.sqlite is over 10 MB");
