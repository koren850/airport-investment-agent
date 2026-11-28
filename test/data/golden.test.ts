// The serving DB reproduces the hand-checked golden rows (test/golden.ts). Skips if the file is missing:
// run `npx tsx etl/build-serving.ts` first. Raw SQL only, so the check does not depend on tool code.
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { DatabaseSync } from "node:sqlite";
import { existsSync, statSync } from "node:fs";
import { resolve } from "node:path";
import * as G from "../golden.js";

const FILE = resolve(import.meta.dirname, "../../data/serving.sqlite");
const has = existsSync(FILE);

describe.skipIf(!has)("serving.sqlite golden rows", () => {
  let db: DatabaseSync;
  beforeAll(() => {
    db = new DatabaseSync(FILE, { readOnly: true });
  });
  afterAll(() => db.close());
  const get = <T>(sql: string, ...p: (string | number)[]) => db.prepare(sql).get(...p) as T;
  const all = <T>(sql: string, ...p: (string | number)[]) => db.prepare(sql).all(...p) as T[];
  const delay = (a: string, d: string, from: number, to: number) =>
    get<{ pct: number; nas: number | null }>(
      `SELECT ROUND(100.0*SUM(del15)/(SUM(flights)-SUM(cancelled)),2) pct, ROUND(SUM(nas_min)/SUM(flights),2) nas
       FROM otp_airport_month WHERE airport=? AND dir=? AND year*100+month BETWEEN ? AND ?`,
      a,
      d,
      from,
      to,
    );

  it("G1 BOS TAF all-in FY2024", () => {
    const r = get<{ v: number }>(
      "SELECT enpl_total v FROM taf_year WHERE locid=? AND fy=?",
      G.G1_BOS_TAF_FY2024.locid,
      G.G1_BOS_TAF_FY2024.fy,
    );
    expect(r.v).toBe(G.G1_BOS_TAF_FY2024.enplanements);
  });

  it("G5 LAX departures Aug 2026: 3,572 / 16,360", () => {
    const g = G.G5_LAX_AUG2026_DEP;
    const r = get<{ d: number; n: number }>(
      "SELECT del15 d, flights-cancelled n FROM otp_airport_month WHERE airport=? AND year=? AND month=? AND dir=?",
      g.airport,
      g.year,
      g.month,
      g.dir,
    );
    expect(r).toEqual({ d: g.del15, n: g.scheduled });
    expect(Math.round((10000 * r.d) / r.n) / 100).toBe(g.pct);
  });

  it("G6 12-month departure delay LAX / SNA / SFO", () => {
    for (const [a, pct] of Object.entries(G.G6_DEP_DELAY_12M)) {
      expect(delay(a, "dep", G.OTP_WINDOW.from, G.OTP_WINDOW.to).pct, a).toBe(pct);
      expect(get<{ v: number }>("SELECT del15_pct v FROM delay_12m WHERE airport=? AND dir='dep'", a).v, `${a} delay_12m`).toBe(pct);
    }
  });

  it("August 2026 departure delay, 1 decimal", () => {
    for (const [a, pct] of Object.entries(G.DEP_DELAY_AUG2026)) {
      const r = get<{ v: number }>(
        "SELECT ROUND(100.0*del15/(flights-cancelled),1) v FROM otp_airport_month WHERE airport=? AND year=2026 AND month=8 AND dir='dep'",
        a,
      );
      expect(r.v, a).toBe(pct);
    }
  });

  it("G7 SFO 12-month arrivals: 34.86 % and 11.04 NAS min", () => {
    const g = G.G7_SFO_ARR_12M;
    expect(delay(g.airport, g.dir, G.OTP_WINDOW.from, G.OTP_WINDOW.to)).toEqual({ pct: g.pct, nas: g.nasMinPerFlight });
    const m = get<{ p: number; n: number }>(
      "SELECT del15_pct p, nas_min_per_flight n FROM delay_12m WHERE airport=? AND dir=?",
      g.airport,
      g.dir,
    );
    expect(m).toEqual({ p: g.pct, n: g.nasMinPerFlight });
  });

  it("G8 ANC 2025 class F: 36,053 departures, 14.3 / 10.1 / 2.8 %", () => {
    const g = G.G8_ANC_2025;
    for (const mi of [2000, 2500, 3000] as const) {
      const m = get<{ d: number; l: number; p: number }>(
        "SELECT departures d, long_departures l, long_dep_pct p FROM route_mix WHERE origin=? AND year=? AND scope=? AND threshold_mi=?",
        g.origin,
        g.year,
        g.scope,
        mi,
      );
      expect(m.d).toBe(g.departures);
      expect(m.l).toBe(g.longDepartures[mi]);
      expect(Math.round((1000 * m.l) / m.d) / 10).toBe(g.pct[mi]);
      // same number from the raw route rows
      const r = get<{ l: number }>(
        "SELECT SUM(CASE WHEN distance>=? THEN departures END) l FROM t100_route_year WHERE origin=? AND year=? AND class='F' AND src IN ('GEE','FJE')",
        mi,
        g.origin,
        g.year,
      );
      expect(r.l).toBe(g.longDepartures[mi]);
    }
  });

  it("G9 ANC 2024 domestic class F at 2,000 mi: 4,763 / 39,802 = 12.0 % (from the band table)", () => {
    const g = G.G9_ANC_2024_DOM;
    const r = get<{ d: number; l: number }>(
      "SELECT SUM(departures) d, SUM(CASE WHEN band>=? THEN departures END) l FROM t100_distance_band WHERE origin=? AND year=? AND class='F' AND src=?",
      g.mi,
      g.origin,
      g.year,
      g.src,
    );
    expect(r).toEqual({ d: g.departures, l: g.long });
    expect(Math.round((1000 * r.l) / r.d) / 10).toBe(g.pct);
  });

  it("G10 ANC 2025 all classes at 2,500 mi: 43.1 %, above the class F share", () => {
    const g = G.G10_ANC_2025_ALL;
    const m = get<{ d: number; l: number; p: number }>(
      "SELECT departures d, long_departures l, long_dep_pct p FROM route_mix WHERE origin=? AND year=? AND scope=? AND threshold_mi=?",
      g.origin,
      g.year,
      g.scope,
      g.mi,
    );
    expect({ d: m.d, l: m.l }).toEqual({ d: g.departures, l: g.longDepartures });
    expect(Math.round((1000 * m.l) / m.d) / 10).toBe(g.pct); // from counts: the stored 2-decimal pct would double-round
    expect(m.p).toBeGreaterThan(G.G8_ANC_2025.pct[2500]);
    const b = get<{ d: number; l: number }>(
      "SELECT SUM(departures) d, SUM(CASE WHEN band>=2500 THEN departures END) l FROM t100_distance_band WHERE origin='ANC' AND year=2025 AND src IN ('GEE','FJE')",
    );
    expect(b).toEqual({ d: g.departures, l: g.longDepartures });
  });

  it("G13 SFO arrivals Oct 2025 - Mar 2026: 24.64 % and 7.14 NAS min", () => {
    const g = G.G13_SFO_ARR_OCT25_MAR26;
    expect(delay(g.airport, g.dir, g.from, g.to)).toEqual({ pct: g.pct, nas: g.nasMinPerFlight });
  });

  it("BOS CY2025 boardings 21,021,153", () => {
    const g = G.G_BOS_CY2025;
    expect(get<{ v: number }>("SELECT enplanements v FROM enplanements_cy WHERE locid=? AND year=?", g.locid, g.year).v).toBe(
      g.enplanements,
    );
    expect(get<{ v: number }>("SELECT enpl_2025 v FROM airport WHERE iata=?", g.locid).v).toBe(g.enplanements);
  });

  it("national busiest is ATL with 51,459,786", () => {
    const g = G.NATIONAL_BUSIEST_CY2025;
    expect(get<{ iata: string; v: number }>("SELECT iata, enpl_2025 v FROM airport ORDER BY enpl_2025 DESC LIMIT 1")).toEqual({
      iata: g.locid,
      v: g.enplanements,
    });
  });

  it("TAF added boardings FY2025 -> FY2035", () => {
    for (const [a, added] of Object.entries(G.TAF_ADDED_FY2025_2035)) {
      const r = get<{ v: number }>(
        "SELECT (SELECT enpl_total FROM taf_year WHERE locid=? AND fy=2035) - (SELECT enpl_total FROM taf_year WHERE locid=? AND fy=2025) v",
        a,
        a,
      );
      expect(r.v, a).toBe(added);
    }
  });

  it('"London" matches GON and LOZ', () => {
    const r = all<{ iata: string }>("SELECT iata FROM airport WHERE municipality LIKE '%London%' OR name LIKE '%London%' ORDER BY iata");
    expect(r.map((x) => x.iata)).toEqual([...G.LONDON_MATCHES]);
  });

  it("structure: territories present, aliases applied, counts and size in budget", () => {
    const c = G.SERVING_CHECKS;
    for (const a of c.present) expect(get<{ n: number }>("SELECT COUNT(*) n FROM airport WHERE iata=?", a).n, a).toBe(1);
    for (const a of c.absent) {
      expect(get<{ n: number }>("SELECT COUNT(*) n FROM airport WHERE iata=?", a).n, a).toBe(0);
      expect(get<{ n: number }>("SELECT COUNT(*) n FROM enplanements_cy WHERE locid=?", a).n, a).toBe(0);
    }
    expect(get<{ n: number }>("SELECT COUNT(*) n FROM airport WHERE hub_class IS NOT NULL").n).toBe(c.hubAirports);
    expect(get<{ n: number }>("SELECT COUNT(*) n FROM enplanements_cy WHERE locid='DJT' AND year=2024").n).toBe(1);
    expect(get<{ n: number }>("SELECT COUNT(*) n FROM t100_route_year WHERE origin='DJT'").n).toBe(c.t100RouteOriginDJT);
    expect(get<{ n: number }>("SELECT COUNT(*) n FROM t100_route_year WHERE origin='PBI'").n).toBe(c.t100RouteOriginPBI);
    const routes = get<{ n: number }>("SELECT COUNT(*) n FROM t100_route_year").n;
    expect(routes).toBeGreaterThanOrEqual(c.t100RouteTotal[0]);
    expect(routes).toBeLessThanOrEqual(c.t100RouteTotal[1]);
    const tables = all<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table'");
    const rows = tables.reduce((s, t) => s + get<{ n: number }>(`SELECT COUNT(*) n FROM "${t.name}"`).n, 0);
    expect(rows).toBeGreaterThanOrEqual(c.rowsTotal[0]);
    expect(rows).toBeLessThanOrEqual(c.rowsTotal[1]);
    expect(statSync(FILE).size).toBeLessThan(c.maxBytes);
  });

  it("provenance: every data table has a table_meta row with a source URL and data-through", () => {
    const data = all<{ name: string }>("SELECT name FROM sqlite_master WHERE type='table' AND name NOT IN ('table_meta','source_meta')");
    for (const { name } of data) {
      const m = get<{ source_url: string; data_through: string }>(
        "SELECT source_url, data_through FROM table_meta WHERE table_name=?",
        name,
      );
      expect(m, name).toBeTruthy();
      expect(m.source_url, name).toMatch(/^https?:\/\//);
      expect(m.data_through, name).toBeTruthy();
    }
    expect(get<{ n: number }>("SELECT COUNT(*) n FROM source_meta").n).toBe(31);
  });

  it("no -wal / -shm files next to the committed DB", () => {
    expect(existsSync(FILE + "-wal")).toBe(false);
    expect(existsSync(FILE + "-shm")).toBe(false);
  });
});
