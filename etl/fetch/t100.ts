// Fetch script: BTS T-100 segment data -> tables t100_route_year and t100_carrier_year in data/snapshot.sqlite. The details are below the import.
import { errorMessage } from "../../src/core/errorMessage.js";
// BTS T-100 Segment (All Carriers) via the TranStats form POST.
// GEE = domestic segment, FJE = international segment. Years: 2024, 2025, 2019 (pre-COVID baseline).
// Raw CSV is streamed out of the zip and aggregated; the zip is deleted afterwards.
// Idempotent: a (table, year) already in source_meta is skipped.
//
// Output tables:
//   t100_route_year   (src, year, class, origin, dest, distance) -> departures, seats, passengers, freight
//   t100_carrier_year (src, year, class, origin, carrier)        -> departures, seats, passengers
// CLASS: F = scheduled passenger, L = non-scheduled passenger (charter),
//   G = Scheduled All Cargo, P = Non-Scheduled Civilian All Cargo (the BTS names).
//   Passenger analysis should filter class IN ('F','L'); ANC is dominated by cargo otherwise.
// Usage: tsx etl/fetch/t100.ts [years...]   e.g. tsx etl/fetch/t100.ts 2024 2025

import { rmSync, existsSync } from "node:fs";
import { join } from "node:path";
import { RAW_DIR, UA, columnIndex, log, num, openDb, recordSource, saveWhole, sha256File, splitCsv, tx, zipCsvLines } from "./lib.js";

const TABLES = { GEE: "T-100 Domestic Segment (All Carriers)", FJE: "T-100 International Segment (All Carriers)" } as const;
const FIELDS = [
  "YEAR",
  "MONTH",
  "ORIGIN",
  "DEST",
  "DISTANCE",
  "DEPARTURES_PERFORMED",
  "SEATS",
  "PASSENGERS",
  "FREIGHT",
  "UNIQUE_CARRIER",
  "CLASS",
] as const;
const pageUrl = (t: string) => `https://www.transtats.bts.gov/DL_SelectFields.aspx?gnoyr_VQ=${t}&QO_fu146_anzr=Nv4%20Pn44vr45`;

const years = process.argv.slice(2).map(Number).filter(Boolean);
const YEARS = years.length ? years : [2024, 2025, 2019];

const db = openDb();
db.exec(`
CREATE TABLE IF NOT EXISTS t100_route_year (src TEXT, year INT, class TEXT, origin TEXT, dest TEXT, distance INT,
  departures INT, seats INT, passengers INT, freight_lb INT, PRIMARY KEY (src, year, class, origin, dest, distance));
CREATE TABLE IF NOT EXISTS t100_carrier_year (src TEXT, year INT, class TEXT, origin TEXT, carrier TEXT,
  departures INT, seats INT, passengers INT, PRIMARY KEY (src, year, class, origin, carrier));`);

/** The value of a hidden form field in the TranStats page; throws when the field is not there. */
function hidden(html: string, name: string): string {
  const m =
    html.match(new RegExp(`name="${name.replace(/\$/g, "\\$")}"[^>]*value="([^"]*)"`)) ??
    html.match(new RegExp(`value="([^"]*)"[^>]*name="${name}"`));
  if (!m) throw new Error(`hidden field ${name} not found`);
  return m[1]!;
}

/**
 * Downloads the zip of one table and year by sending the TranStats download form: a GET for the page's cookies and
 * hidden fields, then a POST with the fields wanted. A zip already in data/raw is used as it is.
 */
async function fetchZip(table: keyof typeof TABLES, year: number): Promise<string> {
  const dest = join(RAW_DIR, `t100_${table}_${year}.zip`);
  if (existsSync(dest)) return dest;
  const get = await fetch(pageUrl(table), { headers: { "user-agent": UA } });
  const cookie = (get.headers.getSetCookie?.() ?? []).map((c) => c.split(";")[0]).join("; ");
  const html = await get.text();
  const form = new URLSearchParams();
  for (const f of ["__VIEWSTATE", "__VIEWSTATEGENERATOR", "__EVENTVALIDATION"]) form.set(f, hidden(html, f));
  form.set("cboGeography", "All");
  form.set("cboYear", String(year));
  form.set("cboPeriod", "All");
  form.set("btnDownload", "Download");
  for (const f of FIELDS) form.set(f, "on");
  log(`POST ${table} ${year} (slow host, a few minutes)`);
  const res = await fetch(pageUrl(table), {
    method: "POST",
    headers: { "user-agent": UA, "content-type": "application/x-www-form-urlencoded", cookie, referer: pageUrl(table) },
    body: form,
  });
  const type = res.headers.get("content-type") ?? "";
  if (!res.ok || !type.includes("zip")) throw new Error(`TranStats ${table} ${year}: HTTP ${res.status} ${type}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await saveWhole(dest, buf); // dest exists only when the whole zip arrived, so the existsSync above never reuses half a download
  log(`saved ${dest} (${(buf.length / 1e6).toFixed(1)} MB)`);
  return dest;
}

/**
 * One table and year: sums the raw rows into route rows and carrier rows, writes both and the source_meta row in one
 * transaction, then deletes the zip. Skipped when source_meta already has this table and year.
 */
async function ingest(table: keyof typeof TABLES, year: number) {
  const source = `t100_${table}_${year}`;
  if (db.prepare("SELECT 1 FROM source_meta WHERE source=?").get(source)) return log(`skip (in db) ${source}`);
  const zip = await fetchZip(table, year);
  const sha = await sha256File(zip);

  const routes = new Map<string, number[]>(); // key -> [deps, seats, pax, freight]
  const carriers = new Map<string, number[]>(); // key -> [deps, seats, pax]
  let col: Record<(typeof FIELDS)[number], number> | undefined,
    rows = 0,
    maxMonth = 0;
  for await (const line of zipCsvLines(zip)) {
    const c = splitCsv(line);
    if (!col) {
      col = columnIndex(
        c.map((h) => h.trim().toUpperCase()),
        FIELDS,
        source,
      );
      continue;
    }
    const g = (k: (typeof FIELDS)[number]) => c[col![k]] ?? "";
    if (!g("ORIGIN")) continue;
    rows++;
    maxMonth = Math.max(maxMonth, num(g("MONTH")));
    const deps = num(g("DEPARTURES_PERFORMED")),
      seats = num(g("SEATS")),
      pax = num(g("PASSENGERS")),
      fr = num(g("FREIGHT"));
    const rk = [g("CLASS"), g("ORIGIN"), g("DEST"), Math.round(num(g("DISTANCE")))].join("|");
    const r = routes.get(rk) ?? [0, 0, 0, 0];
    r[0]! += deps;
    r[1]! += seats;
    r[2]! += pax;
    r[3]! += fr;
    routes.set(rk, r);
    const ck = [g("CLASS"), g("ORIGIN"), g("UNIQUE_CARRIER")].join("|");
    const cr = carriers.get(ck) ?? [0, 0, 0];
    cr[0]! += deps;
    cr[1]! += seats;
    cr[2]! += pax;
    carriers.set(ck, cr);
  }
  if (!rows) throw new Error(`${source}: zip had no rows`);
  tx(db, () => {
    const ins = db.prepare("INSERT OR REPLACE INTO t100_route_year VALUES (?,?,?,?,?,?,?,?,?,?)");
    for (const [k, v] of routes) {
      const [cls, o, d, dist] = k.split("|");
      ins.run(table, year, cls!, o!, d!, Number(dist), Math.round(v[0]!), Math.round(v[1]!), Math.round(v[2]!), Math.round(v[3]!));
    }
    const insC = db.prepare("INSERT OR REPLACE INTO t100_carrier_year VALUES (?,?,?,?,?,?,?,?)");
    for (const [k, v] of carriers) {
      const [cls, o, car] = k.split("|");
      insC.run(table, year, cls!, o!, car!, Math.round(v[0]!), Math.round(v[1]!), Math.round(v[2]!));
    }
    recordSource(db, {
      source,
      url: pageUrl(table),
      dataThrough: `${year}-${String(maxMonth).padStart(2, "0")}`,
      rows,
      sha256: sha,
      note: `${TABLES[table]}; aggregated to ${routes.size} route rows, ${carriers.size} carrier rows; fields ${FIELDS.join(",")}`,
    });
  });
  rmSync(zip);
  log(`${source}: ${rows} raw rows -> ${routes.size} routes, through month ${maxMonth}`);
}

for (const year of YEARS)
  for (const t of ["GEE", "FJE"] as const) {
    try {
      await ingest(t, year);
    } catch (e) {
      console.error(`FAILED t100 ${t} ${year}:`, errorMessage(e));
      process.exitCode = 1;
    }
  }
