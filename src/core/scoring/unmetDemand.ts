// Unmet-demand proxies of one airport. Read by get_unmet_demand_proxies.

import type { DataStore } from "../data/store.js";
import { delayWindows, type MetricsRow } from "../data/metrics.js";
import { FULL_PCT } from "./config.js";
import { eventCaveat, type EventCaveat } from "./congestion.js";

// Unmet demand. It cannot be observed, so this returns four labelled proxies and a range, never one number:
// the gap to the class peers since 2019, how full the planes are, flights and seats against 2019, and arrival delays.

/** Median of a list; undefined for an empty one. */
const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length ? (s.length % 2 ? s[(s.length - 1) / 2]! : (s[s.length / 2 - 1]! + s[s.length / 2]!) / 2) : undefined;
};
const some = (xs: (number | undefined)[]) => xs.filter((x): x is number => x !== undefined);
const r3 = (x?: number) => (x === undefined ? undefined : Math.round(x * 1000) / 1000); // ratios: 3 decimals
const growthPct = (ratio?: number) => (ratio === undefined ? undefined : Math.round((ratio - 1) * 1000) / 10); // 1.016 -> 1.6
const r1 = (x?: number) => (x === undefined ? undefined : Math.round(x * 10) / 10); // percentages and minutes: 1 decimal

/**
 * Four proxies and a range. Every ...Pct field is percent; the two `ratio` fields are boardings in 2025 / boardings in 2019.
 * A classMedian... field is the median of the airport's hub class. A field is absent when its data is missing.
 */
export interface UnmetDemand {
  airport: string;
  hub: string;
  peerGap: {
    upperBoundEnplanements?: number;
    enpl2025?: number;
    enpl2019?: number;
    ratio?: number;
    classMedianRatio?: number;
    growthPct?: number;
    classMedianGrowthPct?: number;
  };
  fullness: {
    loadFactorPct?: number;
    classMedianLoadFactorPct?: number;
    fullThresholdPct: number;
    monthsAtFull?: number;
    monthsChecked: number;
  };
  // change since 2019 in percent (-11 = 11% fewer), like every other ...Pct field here
  supply: {
    departuresVs2019Pct?: number;
    seatsVs2019Pct?: number;
    classMedianDeparturesVs2019Pct?: number;
    classMedianSeatsVs2019Pct?: number;
  };
  delay: {
    arrDelayPct?: number;
    classMedianArrDelayPct?: number;
    nasPerArr?: number;
    classMedianNas?: number;
    arrDelayByMonth: { month: string; pct: number }[];
    temporaryEvent?: EventCaveat;
  };
  range: string;
}

/**
 * The proxies of one airport, each next to the median of its hub class. Undefined when the airport is not in `rows`.
 * Reads the monthly load factors and the monthly arrival delays from the database; everything else comes from `rows`.
 * The peer gap is floored at 0: an airport that grew faster than its class has no gap.
 */
export async function unmetDemand(data: DataStore, rows: MetricsRow[], airport: string): Promise<UnmetDemand | undefined> {
  const a = rows.find((r) => r.iata === airport);
  if (!a) return undefined;
  const peers = rows.filter((r) => r.hub === a.hub);
  const ratio = (r: MetricsRow) => (r.enpl && r.e2019 ? r.enpl / r.e2019 : undefined);
  const med = (get: (r: MetricsRow) => number | undefined) => median(some(peers.map(get)));
  // Units: the stored load factor and arrival delay rate are fractions (0.85); every field named ...Pct in the result is percent (85).
  // Only the two growth ratios stay as ratios.
  const pct = (fraction?: number) => (fraction === undefined ? undefined : fraction * 100);
  const change = (now?: number, then?: number) => (now && then ? now / then - 1 : undefined);

  // Peer gap: what the airport would carry if it had grown like its class median since 2019. An upper bound.
  const classRatio = med(ratio);
  const gap = a.e2019 && a.enpl && classRatio ? Math.max(0, a.e2019 * classRatio - a.enpl) : undefined;

  // Fullness: load factor, and in how many of the last 12 months planes were 85% full (all classes, monthly table)
  const months = await data.all<{ load_factor: number }>(
    "SELECT load_factor FROM t100_airport_month WHERE airport = ? ORDER BY month DESC LIMIT 12",
    [airport],
  );
  // Delay: arrivals delayed by month, over the same window as the 12-month figures (an airport with no on-time data has no window)
  const window = (await delayWindows(data)).find((w) => w.airport === airport);
  const byMonth = window
    ? await data.all<{ year: number; month: number; pct: number }>(
        `SELECT year, month, ROUND(100.0 * del15 / (flights - cancelled), 1) pct FROM otp_airport_month
         WHERE airport = ? AND dir = 'arr' AND year * 100 + month BETWEEN ? AND ? ORDER BY year, month`,
        [airport, window.window_from, window.window_to],
      )
    : [];
  const temporaryEvent = window && (await eventCaveat(data, airport, window.window_from, window.window_to));

  return {
    airport,
    hub: a.hub,
    peerGap: {
      upperBoundEnplanements: gap === undefined ? undefined : Math.round(gap),
      enpl2025: a.enpl,
      enpl2019: a.e2019,
      ratio: r3(ratio(a)),
      classMedianRatio: r3(classRatio),
      // The same two ratios as percent growth since 2019: a model given only 1.016 writes "1.6%" itself, and the number guard rightly blocks it.
      // Taken from the rounded ratios shown, so the two always agree.
      growthPct: growthPct(r3(ratio(a))),
      classMedianGrowthPct: growthPct(r3(classRatio)),
    },
    fullness: {
      loadFactorPct: r1(pct(a.loadFactor)),
      classMedianLoadFactorPct: r1(pct(med((r) => r.loadFactor))),
      fullThresholdPct: FULL_PCT,
      monthsAtFull: months.filter((m) => m.load_factor >= FULL_PCT).length,
      monthsChecked: months.length,
    },
    supply: {
      departuresVs2019Pct: r1(pct(change(a.dep25, a.dep19))),
      seatsVs2019Pct: r1(pct(change(a.seats25, a.seats19))),
      classMedianDeparturesVs2019Pct: r1(pct(med((r) => change(r.dep25, r.dep19)))),
      classMedianSeatsVs2019Pct: r1(pct(med((r) => change(r.seats25, r.seats19)))),
    },
    delay: {
      arrDelayPct: r1(pct(a.arrDelayRate)),
      classMedianArrDelayPct: r1(pct(med((r) => r.arrDelayRate))),
      nasPerArr: r1(a.nasPerArr),
      classMedianNas: r1(med((r) => r.nasPerArr)),
      arrDelayByMonth: byMonth.map((m) => ({ month: `${m.year}-${String(m.month).padStart(2, "0")}`, pct: m.pct })),
      ...(temporaryEvent && { temporaryEvent }),
    },
    range:
      gap === undefined
        ? "cannot be estimated"
        : `between 0 and ${Math.round(gap).toLocaleString("en-US")} enplanements (upper bound; includes weak demand, not only capacity)`,
  };
}
