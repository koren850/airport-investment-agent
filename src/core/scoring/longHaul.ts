import type { DataStore } from "../data/store.js";
import { DATA_YEAR } from "../data/period.js";
import { LONG_HAUL_MI, LONG_HAUL_SENSITIVITY } from "./config.js";

// Long-haul share: scheduled passenger flights (class F), domestic + international, from the 500-mile band table.

export interface LongHaulResult {
  airport: string;
  year: number;
  thresholdMi: number;
  departures: number;
  longDepartures: number;
  sharePct: number; // by departures
  paxSharePct: number; // by passengers
  sensitivity: { thresholdMi: number; sharePct: number }[];
  withCargoSharePct: number; // all four T-100 classes: scheduled passenger (F) plus charter passenger (L) and all-cargo (G, P)
  topDestinations: { dest: string; distanceMi: number; departures: number }[];
}

const pct1 = (part: number, whole: number) => (whole ? Math.round((1000 * part) / whole) / 10 : 0);

export async function longHaulShare(
  data: DataStore,
  airport: string,
  year = DATA_YEAR,
  thresholdMi = LONG_HAUL_MI,
): Promise<LongHaulResult | undefined> {
  // band = distance rounded down to 500 miles, so any threshold that is a multiple of 500 is exact
  const sql = (classes: string) => `SELECT SUM(departures) deps, SUM(CASE WHEN band >= ? THEN departures ELSE 0 END) long_deps,
    SUM(passengers) pax, SUM(CASE WHEN band >= ? THEN passengers ELSE 0 END) long_pax
    FROM t100_distance_band WHERE origin = ? AND year = ? AND class ${classes} AND src IN ('GEE', 'FJE')`;
  type Sums = { deps: number | null; long_deps: number | null; pax: number | null; long_pax: number | null };
  const at = async (mi: number, classes = "= 'F'") => (await data.all<Sums>(sql(classes), [mi, mi, airport, year]))[0]!;
  const main = await at(thresholdMi);
  if (!main.deps) return undefined;
  const cargo = await at(thresholdMi, "IN ('F', 'L', 'G', 'P')");
  const levels = [...new Set([...LONG_HAUL_SENSITIVITY, thresholdMi])].sort((a, b) => a - b);
  const sensitivity = await Promise.all(
    levels.map(async (mi) => ({ thresholdMi: mi, sharePct: pct1((await at(mi)).long_deps ?? 0, main.deps!) })),
  );
  // destinations exist for the data year only (the route table holds that one year)
  const routes =
    year === DATA_YEAR
      ? await data.all<{ dest: string; distance: number; deps: number }>(
          `SELECT dest, distance, SUM(departures) deps FROM t100_route_year WHERE origin = ? AND year = ? AND class = 'F' AND distance >= ?
           GROUP BY dest, distance ORDER BY deps DESC, dest LIMIT 5`,
          [airport, DATA_YEAR, thresholdMi],
        )
      : [];
  const topDestinations = routes.map((r) => ({ dest: r.dest, distanceMi: r.distance, departures: r.deps }));
  return {
    airport,
    year,
    thresholdMi,
    departures: main.deps,
    longDepartures: main.long_deps ?? 0,
    sharePct: pct1(main.long_deps ?? 0, main.deps),
    paxSharePct: pct1(main.long_pax ?? 0, main.pax ?? 0),
    sensitivity,
    withCargoSharePct: pct1(cargo.long_deps ?? 0, cargo.deps ?? 0),
    topDestinations,
  };
}
