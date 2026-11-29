// Fetch script: BTS on-time performance -> table otp_airport_month in data/snapshot.sqlite. The details are below the import.
import { errorMessage } from "../../src/core/errorMessage.js";
// BTS On-Time Performance (Reporting Carrier) monthly PREZIP files.
// Finds the latest published month by HEAD probing, takes the last N months (default 12),
// aggregates each ~600k-row month to airport x month x direction, then deletes the zip.
// Slow host (~40-100 KB/s, ~32 MB per month): downloads run 3 at a time. Idempotent via source_meta.
//
// Output: otp_airport_month (airport, year, month, dir) dir = 'dep' (by Origin) | 'arr' (by Dest)
//   flights, cancelled, diverted, del15 (DepDel15/ArrDel15 among operated flights),
//   delay_sum/delay_n (mean delay minutes, early = negative), taxi_sum/taxi_n (TaxiOut for dep, TaxiIn for arr),
//   cause minutes (arr only, BTS attributes causes to arriving flights): carrier, weather, nas, security, late_aircraft.
// Scope caveat: reporting carriers only (large US carriers); small regional airports are partly missing.
// Usage: tsx etl/fetch/otp.ts [months=12]

import { existsSync, rmSync } from "node:fs";
import { join } from "node:path";
import { RAW_DIR, UA, columnIndex, download, log, num, openDb, recordSource, sha256File, splitCsv, tx, zipCsvLines } from "./lib.js";

// The columns read from each monthly file. A file without one of them is refused (columnIndex), not read as blanks.
const COLUMNS = [
  "Origin",
  "Dest",
  "Cancelled",
  "Diverted",
  "DepDelay",
  "ArrDelay",
  "DepDel15",
  "ArrDel15",
  "TaxiOut",
  "TaxiIn",
  "CarrierDelay",
  "WeatherDelay",
  "NASDelay",
  "SecurityDelay",
  "LateAircraftDelay",
] as const;

const N = Number(process.argv[2] ?? 12);
const CONCURRENCY = 3;
const url = (y: number, m: number) =>
  `https://www.transtats.bts.gov/PREZIP/On_Time_Reporting_Carrier_On_Time_Performance_1987_present_${y}_${m}.zip`;

const db = openDb();
db.exec(`CREATE TABLE IF NOT EXISTS otp_airport_month (airport TEXT, year INT, month INT, dir TEXT,
  flights INT, cancelled INT, diverted INT, del15 INT, delay_sum REAL, delay_n INT, taxi_sum REAL, taxi_n INT,
  carrier_min REAL, weather_min REAL, nas_min REAL, security_min REAL, late_aircraft_min REAL,
  PRIMARY KEY (airport, year, month, dir))`);

/** True when the zip of a month is published (a HEAD request). */
async function exists(u: string) {
  const r = await fetch(u, { method: "HEAD", headers: { "user-agent": UA } });
  return r.ok;
}

// Latest published month: walk back from the current month.
const months: [number, number][] = [];
{
  const d = new Date();
  let y = d.getUTCFullYear(),
    m = d.getUTCMonth() + 1;
  let found = false;
  for (let i = 0; i < 8 && !found; i++) {
    if (await exists(url(y, m))) found = true;
    else if (--m === 0) {
      m = 12;
      y--;
    }
  }
  if (!found) throw new Error("no OTP month found in the last 8 months");
  for (let i = 0; i < N; i++) {
    months.push([y, m]);
    if (--m === 0) {
      m = 12;
      y--;
    }
  }
  log(`OTP months: ${months.map(([a, b]) => `${a}-${b}`).join(", ")}`);
}

type Agg = number[]; // [flights, cancelled, diverted, del15, delay_sum, delay_n, taxi_sum, taxi_n, carrier, weather, nas, security, late]

/**
 * One month: downloads the zip, adds every flight to its origin airport (dep) and its destination airport (arr),
 * writes the rows and the source_meta row in one transaction, then deletes the zip. Skipped when source_meta already has the month.
 * A cancelled flight counts in flights and cancelled only: it has no delay or taxi time.
 */
async function ingest(y: number, m: number) {
  const source = `otp_${y}_${String(m).padStart(2, "0")}`;
  if (db.prepare("SELECT 1 FROM source_meta WHERE source=?").get(source)) return log(`skip (in db) ${source}`);
  const name = `otp_${y}_${m}.zip`;
  const zip = await download(url(y, m), name);
  const sha = await sha256File(zip);
  const aggs = new Map<string, Agg>();
  const bump = (key: string) => {
    let a = aggs.get(key);
    if (!a) aggs.set(key, (a = new Array(13).fill(0)));
    return a;
  };
  let col: Record<(typeof COLUMNS)[number], number> | undefined,
    rows = 0;
  for await (const line of zipCsvLines(zip)) {
    const c = splitCsv(line);
    if (!col) {
      col = columnIndex(
        c.map((h) => h.trim()),
        COLUMNS,
        source,
      );
      continue;
    }
    const g = (k: (typeof COLUMNS)[number]) => c[col![k]] ?? "";
    rows++;
    const cancelled = num(g("Cancelled")) === 1,
      diverted = num(g("Diverted")) === 1;
    for (const dir of ["dep", "arr"] as const) {
      const ap = dir === "dep" ? g("Origin") : g("Dest");
      const a = bump(`${ap}|${dir}`);
      a[0]!++;
      if (cancelled) {
        a[1]!++;
        continue;
      }
      if (diverted) a[2]!++;
      const del = dir === "dep" ? g("DepDelay") : g("ArrDelay");
      const d15 = dir === "dep" ? g("DepDel15") : g("ArrDel15");
      if (d15 !== "") a[3]! += num(d15);
      if (del !== "") {
        a[4]! += num(del);
        a[5]!++;
      }
      const taxi = dir === "dep" ? g("TaxiOut") : g("TaxiIn");
      if (taxi !== "") {
        a[6]! += num(taxi);
        a[7]!++;
      }
      if (dir === "arr") {
        a[8]! += num(g("CarrierDelay"));
        a[9]! += num(g("WeatherDelay"));
        a[10]! += num(g("NASDelay"));
        a[11]! += num(g("SecurityDelay"));
        a[12]! += num(g("LateAircraftDelay"));
      }
    }
  }
  if (!rows) throw new Error(`${source}: no rows`);
  tx(db, () => {
    const ins = db.prepare("INSERT OR REPLACE INTO otp_airport_month VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)");
    for (const [k, a] of aggs) {
      const [ap, dir] = k.split("|");
      ins.run(ap!, y, m, dir!, ...a.map((v) => Math.round(v * 10) / 10));
    }
    recordSource(db, {
      source,
      url: url(y, m),
      dataThrough: `${y}-${String(m).padStart(2, "0")}`,
      rows,
      sha256: sha,
      note: "BTS On-Time Reporting Carrier; aggregated by Origin (dep) and Dest (arr)",
    });
  });
  rmSync(zip);
  log(`${source}: ${rows} flights -> ${aggs.size} airport rows`);
}

// Three workers share the queue. A month that fails is reported and sets exit code 1; the other months still run.
const queue = [...months];
await Promise.all(
  Array.from({ length: CONCURRENCY }, async () => {
    for (let job = queue.shift(); job; job = queue.shift()) {
      try {
        await ingest(...job);
      } catch (e) {
        console.error(`FAILED otp ${job.join("-")}:`, errorMessage(e));
        if (existsSync(join(RAW_DIR, `otp_${job[0]}_${job[1]}.zip.part`))) rmSync(join(RAW_DIR, `otp_${job[0]}_${job[1]}.zip.part`));
        process.exitCode = 1;
      }
    }
  }),
);
