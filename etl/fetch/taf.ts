// FAA Terminal Area Forecast, FY2025 issue -> tables taf_enplanements, taf_operations, taf_airport.
// scenario 0 = history, 1 = forecast. locid is space padded in the source ('BOS ') -> trimmed here.
// Years kept: 2010-2050 (keeps the file small). FISCAL years: do not mix with FAA CY enplanements without saying so.
// Enplanement columns: aac = air carrier, aat = air taxi, commuter; total = aac + aat + commuter;
//   us_flag / frgn_flag = US-flag vs foreign-flag international enplanements.
// Operations columns: itinerant air carrier / air taxi / GA / military, local GA / military; total = sum of those.

import XLSX from "xlsx";
import { execFileSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { RAW_DIR, download, log, openDb, recordSource, sha256File, tx } from "./lib.js";

const URL = "https://taf.faa.gov/Downloads/APO100_TAF_Final_2025.zip";
const zip = await download(URL, "taf_2025.zip");
const dir = join(RAW_DIR, "taf");
if (!existsSync(join(dir, "Enplanements.xlsx")))
  execFileSync("unzip", ["-o", "-q", zip, "Airports.xlsx", "Enplanements.xlsx", "AirportsOperations.xlsx", "-d", dir]);

// sheet: the first sheet of an extracted workbook, one object per row. n: a number, 0 when the cell is not one. id: a trimmed string.
const sheet = (f: string) => {
  const wb = XLSX.read(readFileSync(join(dir, f)));
  return XLSX.utils.sheet_to_json<Record<string, unknown>>(wb.Sheets[wb.SheetNames[0]!]!, { raw: true });
};
const n = (v: unknown) => (typeof v === "number" ? v : Number(v) || 0);
const id = (v: unknown) => String(v ?? "").trim();

const db = openDb();
db.exec(`
DROP TABLE IF EXISTS taf_enplanements; DROP TABLE IF EXISTS taf_operations; DROP TABLE IF EXISTS taf_airport;
CREATE TABLE taf_enplanements (locid TEXT, fy INT, scenario INT, air_carrier INT, air_taxi INT, commuter INT, total INT,
  intl_us_flag INT, intl_foreign_flag INT, PRIMARY KEY (locid, fy, scenario));
CREATE TABLE taf_operations (locid TEXT, fy INT, scenario INT, itn_air_carrier INT, itn_air_taxi INT, itn_ga INT, itn_mil INT,
  loc_ga INT, loc_mil INT, total INT, PRIMARY KEY (locid, fy, scenario));
CREATE TABLE taf_airport (locid TEXT PRIMARY KEY, faa_region TEXT, name TEXT, city TEXT, state TEXT, hub_size TEXT, atct INT);`);

let e = 0,
  o = 0,
  a = 0;
tx(db, () => {
  const insE = db.prepare("INSERT OR REPLACE INTO taf_enplanements VALUES (?,?,?,?,?,?,?,?,?)");
  for (const r of sheet("Enplanements.xlsx")) {
    const y = n(r.ayear);
    if (y < 2010 || y > 2050) continue;
    const t = n(r.aac) + n(r.aat) + n(r.commuter);
    if (!t) continue;
    insE.run(id(r.locid), y, n(r.scenario), n(r.aac), n(r.aat), n(r.commuter), t, n(r.us_flag), n(r.frgn_flag));
    e++;
  }
  const insO = db.prepare("INSERT OR REPLACE INTO taf_operations VALUES (?,?,?,?,?,?,?,?,?,?)");
  for (const r of sheet("AirportsOperations.xlsx")) {
    const y = n(r.ayear);
    if (y < 2010 || y > 2050) continue;
    const parts = [n(r.itn_Ac), n(r.itn_at), n(r.itn_ga), n(r.itn_mil), n(r.loc_ga), n(r.loc_mil)];
    const t = parts.reduce((s, x) => s + x, 0);
    if (!t) continue;
    insO.run(id(r.locid), y, n(r.scenario), ...parts, t);
    o++;
  }
  const insA = db.prepare("INSERT OR REPLACE INTO taf_airport VALUES (?,?,?,?,?,?,?)");
  for (const r of sheet("Airports.xlsx")) {
    insA.run(id(r.LOCID), id(r.REGION), id(r.APORT_NAME), id(r.CITY), id(r.STATE), id(r.HUB_SIZE), n(r.ATCT_FLAG));
    a++;
  }
  const note = "FAA TAF FY2025 issue (Mar 2026); fiscal years; scenario 0 history / 1 forecast";
  recordSource(db, {
    source: "taf_enplanements",
    url: URL,
    dataThrough: "FY2024 actual (scenario 0); FY2025-2050 forecast",
    rows: e,
    note,
  });
  recordSource(db, { source: "taf_operations", url: URL, dataThrough: "FY2024 actual (scenario 0); FY2025-2050 forecast", rows: o, note });
  recordSource(db, { source: "taf_airport", url: URL, dataThrough: "2026-03", rows: a, note });
});
const sha = await sha256File(zip);
db.prepare("UPDATE source_meta SET sha256=? WHERE source LIKE 'taf_%'").run(sha);
log(`taf: ${e} enplanement rows, ${o} operations rows, ${a} airports`);
