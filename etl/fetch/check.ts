// Sanity checks on the snapshot, run after the fetch scripts: `npm run data:check`.
// A check with an expected value (hand-checked, from test/golden.ts) must match it, or the script exits 1.
// A check without one is only printed, for the eye. Also folds the WAL file into snapshot.sqlite.

import * as golden from "../../test/golden.js";
import { openDb } from "./lib.js";

const db = openDb();
const q = (sql: string) => db.prepare(sql).all() as Record<string, unknown>[];

console.log("\nsource_meta:");
console.table(q("SELECT source, data_through, rows, substr(downloaded_at,1,16) AS downloaded FROM source_meta ORDER BY source"));

/** One sanity check: a query that returns one value, and the value it must have (when one is known). */
interface Check {
  label: string;
  sql: string; // one row with one column, v
  expected?: number | string; // absent: printed, not checked
}
const aug = golden.DEP_DELAY_AUG2026;
/** SQL for the share of Anchorage's 2024 class F departures that fly at least `minMiles`, over the given T-100 sources. */
const share = (minMiles: number, sources: string) =>
  `SELECT round(100.0*sum(CASE WHEN distance>=${minMiles} THEN departures END)/sum(departures),1) AS v
   FROM t100_route_year WHERE src IN (${sources}) AND year=2024 AND origin='ANC' AND class='F'`;
const checks: Check[] = [
  {
    label: "BOS CY2025 enplanements",
    sql: "SELECT enplanements AS v FROM enplanements_cy WHERE locid='BOS' AND year=2025",
    expected: golden.G_BOS_CY2025.enplanements,
  },
  { label: "ANC 2024 domestic class F share >= 2,000 mi, %", sql: share(2000, "'GEE'"), expected: golden.G9_ANC_2024_DOM.pct },
  { label: "ANC 2024 dom+intl class F share >= 3,000 mi, %", sql: share(3000, "'GEE','FJE'") },
  {
    label: "BOS TAF FY2030 enplanements, domestic column (forecast)",
    sql: "SELECT total AS v FROM taf_enplanements WHERE locid='BOS' AND fy=2030",
  },
  {
    label: "SFO 2025 departing passengers, Socrata (about 26.5M)",
    sql: "SELECT sum(passengers) AS v FROM t100_airport_month WHERE airport='SFO' AND month LIKE '2025-%'",
  },
  {
    label: "Aug 2026 departures 15+ min late, % (LAX, SFO, SNA)",
    sql: `SELECT group_concat(airport || ' ' || round(100.0*del15/(flights-cancelled),1), ', ') AS v FROM (
            SELECT * FROM otp_airport_month WHERE year=2026 AND month=8 AND dir='dep' AND airport IN ('LAX','SNA','SFO') ORDER BY airport)`,
    expected: `LAX ${aug.LAX}, SFO ${aug.SFO}, SNA ${aug.SNA}`,
  },
  { label: "on-time months loaded", sql: "SELECT count(DISTINCT year*100+month) AS v FROM otp_airport_month", expected: 12 },
];

console.log("\nchecks:");
let failed = 0;
for (const c of checks) {
  let got: unknown;
  try {
    got = q(c.sql)[0]?.v ?? "(no data)";
  } catch (e) {
    got = `(table missing: ${(e as Error).message})`;
  }
  const verdict = c.expected === undefined ? "shown, not checked" : got === c.expected ? "ok" : `FAILED, expected ${c.expected}`;
  if (verdict.startsWith("FAILED")) failed++;
  console.log(`  ${c.label}: ${got}  [${verdict}]`);
}
db.exec("PRAGMA wal_checkpoint(TRUNCATE)");
if (failed) {
  console.error(`\n${failed} check(s) failed`);
  process.exitCode = 1;
}
