// BTS "AFF - T100 Segment Summary By Origin Airport" on data.bts.gov, Socrata id r495-tyji.
// Live API, no key. Pulled whole (all origins, 2014 -> latest month, ~136k rows) into t100_airport_month,
// so the agent can answer monthly/trailing-12-month questions offline. Re-run to refresh the newest months.
// Caveats: counts include cargo and non-scheduled flights; passengers = DEPARTING segment passengers;
// the newest year is partial (never compare a partial year to a full one; use trailing 12 months).

import { UA, log, openDb, recordSource, tx } from "./lib.js";

const BASE = "https://data.bts.gov/resource/r495-tyji.json";
const COLS = [
  "origin_airport_code",
  "year",
  "reporting_month",
  "total_departures",
  "total_passengers",
  "total_seats",
  "total_load_factor",
  "total_distance_flight_sm",
  "total_freight_lbs",
  "domestic_departures",
  "domestic_passengers",
  "domestic_seats",
  "outbound_international",
  "outbound_international_seats",
];
const PAGE = 50_000;

const db = openDb();
db.exec(`DROP TABLE IF EXISTS t100_airport_month;
CREATE TABLE t100_airport_month (airport TEXT, month TEXT, departures INT, passengers INT, seats INT, load_factor REAL,
  avg_distance_mi REAL, freight_lb INT, dom_departures INT, dom_passengers INT, dom_seats INT, intl_out_departures INT,
  intl_out_seats INT, PRIMARY KEY (airport, month));`);

let offset = 0,
  total = 0,
  latest = "";
const ins = db.prepare("INSERT OR REPLACE INTO t100_airport_month VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)");
// One page of 50,000 rows at a time, until a page comes back short.
for (;;) {
  const q = new URLSearchParams({
    $select: COLS.join(","),
    $order: "origin_airport_code,reporting_month",
    $limit: String(PAGE),
    $offset: String(offset),
  });
  const res = await fetch(`${BASE}?${q}`, { headers: { "user-agent": UA, accept: "application/json" } });
  if (!res.ok) throw new Error(`socrata ${res.status}: ${await res.text()}`);
  const rows = (await res.json()) as Record<string, string | undefined>[];
  const n = (s?: string) => (s == null ? null : Number(s));
  tx(db, () => {
    for (const r of rows) {
      const m = (r.reporting_month ?? "").slice(0, 7);
      if (m > latest) latest = m;
      ins.run(
        r.origin_airport_code ?? "",
        m,
        n(r.total_departures),
        n(r.total_passengers),
        n(r.total_seats),
        n(r.total_load_factor),
        n(r.total_distance_flight_sm),
        n(r.total_freight_lbs),
        n(r.domestic_departures),
        n(r.domestic_passengers),
        n(r.domestic_seats),
        n(r.outbound_international),
        n(r.outbound_international_seats),
      );
    }
  });
  total += rows.length;
  log(`socrata: ${total} rows`);
  if (rows.length < PAGE) break;
  offset += PAGE;
}
recordSource(db, {
  source: "bts_socrata_r495-tyji",
  url: BASE,
  dataThrough: latest,
  rows: total,
  note: "T100 Segment Summary by Origin Airport, monthly; all classes incl. cargo; departing passengers",
});
log(`done: ${total} rows, data through ${latest}`);
