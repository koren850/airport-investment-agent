// OurAirports airports.csv + runways.csv -> tables airport, runway.
// Keeps US airports with an IATA code that have scheduled service, are large/medium airports,
// or appear in the FAA enplanement list (joined later in enplanements.ts via `faa_locid`).
// Region helper: New England = CT, MA, ME, NH, RI, VT (state comes from iso_region "US-MA").
// No gate/terminal data exists in OurAirports (or any public national dataset).

import { readFileSync } from "node:fs";
import { parse } from "csv-parse/sync";
import { download, log, openDb, recordSource, sha256File, tx } from "./lib.js";

const BASE = "https://davidmegginson.github.io/ourairports-data";
const aPath = await download(`${BASE}/airports.csv`, "ourairports_airports.csv");
const rPath = await download(`${BASE}/runways.csv`, "ourairports_runways.csv");

type Row = Record<string, string>;
const airports = parse(readFileSync(aPath), { columns: true, skip_empty_lines: true }) as Row[];
const runways = parse(readFileSync(rPath), { columns: true, skip_empty_lines: true }) as Row[];

const REGION: Record<string, string> = {
  CT: "New England",
  MA: "New England",
  ME: "New England",
  NH: "New England",
  RI: "New England",
  VT: "New England",
  NY: "Mid-Atlantic",
  NJ: "Mid-Atlantic",
  PA: "Mid-Atlantic",
  DE: "Mid-Atlantic",
  MD: "Mid-Atlantic",
  DC: "Mid-Atlantic",
  CA: "Pacific",
  OR: "Pacific",
  WA: "Pacific",
  AK: "Alaska",
  HI: "Hawaii",
};

const keep = airports.filter(
  (a) =>
    a.iso_country === "US" && a.iata_code && (a.scheduled_service === "yes" || a.type === "large_airport" || a.type === "medium_airport"),
);
const idents = new Set(keep.map((a) => a.ident));

const db = openDb();
db.exec(`
DROP TABLE IF EXISTS airport; DROP TABLE IF EXISTS runway;
CREATE TABLE airport (iata TEXT PRIMARY KEY, ident TEXT, icao TEXT, local_code TEXT, name TEXT, type TEXT, state TEXT,
  region TEXT, municipality TEXT, lat REAL, lon REAL, elevation_ft INT, scheduled_service INT);
CREATE TABLE runway (ident TEXT, iata TEXT, le TEXT, he TEXT, length_ft INT, width_ft INT, surface TEXT, lighted INT, closed INT);
CREATE INDEX IF NOT EXISTS runway_iata ON runway(iata);`);

tx(db, () => {
  const ins = db.prepare("INSERT OR REPLACE INTO airport VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)");
  for (const a of keep) {
    const st = (a.iso_region ?? "").replace("US-", "");
    ins.run(
      a.iata_code!,
      a.ident!,
      a.icao_code || null,
      a.local_code || null,
      a.name!,
      a.type!,
      st,
      REGION[st] ?? null,
      a.municipality || null,
      Number(a.latitude_deg),
      Number(a.longitude_deg),
      a.elevation_ft ? Number(a.elevation_ft) : null,
      a.scheduled_service === "yes" ? 1 : 0,
    );
  }
  const iataOf = new Map(keep.map((a) => [a.ident!, a.iata_code!]));
  const insR = db.prepare("INSERT INTO runway VALUES (?,?,?,?,?,?,?,?,?)");
  let n = 0;
  for (const r of runways) {
    if (!idents.has(r.airport_ident!)) continue;
    insR.run(
      r.airport_ident!,
      iataOf.get(r.airport_ident!)!,
      r.le_ident || null,
      r.he_ident || null,
      r.length_ft ? Number(r.length_ft) : null,
      r.width_ft ? Number(r.width_ft) : null,
      r.surface || null,
      Number(r.lighted || 0),
      Number(r.closed || 0),
    );
    n++;
  }
  const today = new Date().toISOString().slice(0, 10);
  recordSource(db, {
    source: "ourairports_airports",
    url: `${BASE}/airports.csv`,
    dataThrough: today,
    rows: keep.length,
    note: "US, IATA, scheduled service or large/medium",
  });
  recordSource(db, { source: "ourairports_runways", url: `${BASE}/runways.csv`, dataThrough: today, rows: n });
});
const [sa, sr] = await Promise.all([sha256File(aPath), sha256File(rPath)]);
db.prepare("UPDATE source_meta SET sha256=? WHERE source=?").run(sa, "ourairports_airports");
db.prepare("UPDATE source_meta SET sha256=? WHERE source=?").run(sr, "ourairports_runways");
log(`airport: ${keep.length} rows; runway rows for kept airports done`);
