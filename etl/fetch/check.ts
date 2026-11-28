// Sanity checks on the snapshot against numbers checked by hand.
// Run after the fetch scripts: `npm run data:check`. Also folds the WAL file into snapshot.sqlite.

import { openDb } from "./lib.js";

const db = openDb();
const q = (sql: string, ...p: (string | number)[]) => db.prepare(sql).all(...p) as Record<string, unknown>[];

console.log("\nsource_meta:");
console.table(q("SELECT source, data_through, rows, substr(downloaded_at,1,16) AS downloaded FROM source_meta ORDER BY source"));

const checks: [string, string, string][] = [
  ["BOS CY2025 enplanements (~21.0M)", "SELECT enplanements AS v FROM enplanements_cy WHERE locid='BOS' AND year=2025", ""],
  [
    "ANC 2024 domestic class F share >= 2,000 mi (12.0%)",
    "SELECT round(100.0*sum(CASE WHEN distance>=2000 THEN departures END)/sum(departures),1) AS v FROM t100_route_year WHERE src='GEE' AND year=2024 AND origin='ANC' AND class='F'",
    "",
  ],
  [
    "ANC 2024 dom+intl class F share >= 3,000 mi",
    "SELECT round(100.0*sum(CASE WHEN distance>=3000 THEN departures END)/sum(departures),1) AS v FROM t100_route_year WHERE src IN ('GEE','FJE') AND year=2024 AND origin='ANC' AND class='F'",
    "",
  ],
  ["BOS TAF FY2030 total enplanements (forecast)", "SELECT total AS v FROM taf_enplanements WHERE locid='BOS' AND fy=2030", ""],
  [
    "SFO 2025 departing pax, Socrata (~26.5M)",
    "SELECT sum(passengers) AS v FROM t100_airport_month WHERE airport='SFO' AND month LIKE '2025-%'",
    "",
  ],
  [
    "Aug 2026 DepDel15 % LAX/SNA/SFO (21.8/23.6/31.9)",
    "SELECT group_concat(airport || ' ' || round(100.0*del15/(flights-cancelled),1), ', ') AS v FROM otp_airport_month WHERE year=2026 AND month=8 AND dir='dep' AND airport IN ('LAX','SNA','SFO')",
    "",
  ],
  ["OTP months loaded", "SELECT count(DISTINCT year*100+month) AS v FROM otp_airport_month", ""],
];
console.log("\nchecks:");
for (const [label, sql] of checks) {
  try {
    console.log(`  ${label}: ${q(sql)[0]?.v ?? "(no data yet)"}`);
  } catch (e) {
    console.log(`  ${label}: (table missing: ${(e as Error).message})`);
  }
}
db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
