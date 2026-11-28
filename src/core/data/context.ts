import type { Facts } from "../scoring/score.js";

// A short, hand-made list of facts the public datasets do not have: legal caps, curfews, new terminals.
// A row with verified: false is shown as "reported" and never changes a score. Set true only after
// reading the primary source (sourceUrl). An airport that is not on this list may still have such a fact.
// These facts live in code, not in the database: changing a row needs a deploy, not a data migration.

export interface ContextRow {
  iata: string;
  field: keyof Facts | "note";
  value: number | boolean | string;
  asOf: string;
  sourceUrl: string;
  quality: "primary" | "secondary";
  verified: boolean;
  note?: string;
}

const FAA_SLOTS = "https://www.faa.gov/about/office_org/headquarters_offices/ato/service_units/systemops/perf_analysis/slot_administration";
const SFO_REPAVING = "https://www.flysfo.com/about/media/press-releases/sfo-runway-repaving-project-ahead-schedule-expected-reopen-early";

// Every row below was read at its sourceUrl on 2026-11-28.
export const SEED_CONTEXT: ContextRow[] = [
  {
    // The cap is in total passengers (MAP = million annual passengers), so the ratio uses total passengers, not boardings.
    // 2025 passengers: https://www.ocair.com/news/2026/01/22/statistics-december-2025 (sourceUrl is the cap table).
    // Year-consistent: 2025 traffic against the cap that applied in 2025. Against the 2026-2030 cap it would be 0.93 (12.2M) or 0.91 (12.5M).
    iata: "SNA", field: "capUtil", value: 0.964, asOf: "2025",
    sourceUrl: "https://www.ocair.com/about/administration/settlement-agreement/key-provisions-settlement-agreement", quality: "primary", verified: true,
    note: "11,369,865 total passengers in 2025 against the 11.8M cap in force through 31 Dec 2025 = 96.4% of the cap. " +
      "For 2026-2030 the cap is 12.2M, or 12.5M only if 11.21M was served in 2021-2025 and mitigation conditions are met: the same traffic would be 93% or 91% of it.",
  },
  {
    iata: "SNA", field: "curfew", value: true, asOf: "2026",
    sourceUrl: "https://www.ocair.com/about/administration/access-noise/reports-resources/", quality: "primary", verified: true,
    note: "commercial departures prohibited 22:00-07:00 and arrivals 23:00-07:00 (until 08:00 on Sundays)",
  },
  {
    iata: "BOS", field: "projectYear", value: 2023, asOf: "2023",
    sourceUrl: "https://www.massport.com/media/newsroom/massport-elected-officials-celebrate-modernization-terminal-e-and-100-years", quality: "primary", verified: true,
    note: "Terminal E modernization: four new gates (12 to 16), construction completed in summer 2023",
  },
  {
    iata: "SFO", field: "note", value: "parallel runways are only 750 ft apart (4,300 ft is needed for side-by-side arrivals in low visibility), so arrivals drop from about 45 to about 36 an hour in poor weather", asOf: "2026",
    sourceUrl: "https://www.flysfo.com/about/airport-operations/policies-regulations/runway-constraints", quality: "primary", verified: true,
  },
  {
    iata: "SFO", field: "note", value: "temporary: Runway 1 Right was closed for repaving from 30 Mar 2026 and expected to reopen by 29 Sep 2026; with a new FAA arrival procedure this cut arrivals from a maximum of 54 to 36 an hour, with 45-48 an hour expected after reopening", asOf: "2026-09",
    sourceUrl: SFO_REPAVING, quality: "primary", verified: true,
  },
  // Slot control: the FAA page names exactly these three US airports. ORD, LAX, EWR and SFO are schedule-reviewed (IATA Level 2), which is not a slot limit.
  {
    iata: "JFK", field: "slot", value: true, asOf: "2026", sourceUrl: FAA_SLOTS, quality: "primary", verified: true,
    note: "FAA uses runway slots to limit scheduled flights (slot controlled, IATA Level 3)",
  },
  {
    iata: "LGA", field: "slot", value: true, asOf: "2026", sourceUrl: FAA_SLOTS, quality: "primary", verified: true,
    note: "FAA uses runway slots to limit scheduled flights (slot controlled, IATA Level 3)",
  },
  {
    iata: "DCA", field: "slot", value: true, asOf: "2026", sourceUrl: FAA_SLOTS, quality: "primary", verified: true,
    note: "FAA uses runway slots to limit scheduled flights (High Density Rule, 14 CFR 93.123: hourly limits on IFR operations)",
  },
];

/**
 * A temporary event that inflates part of the 12-month delay window. The tools show the arrival delay rate
 * with and without these months; the score itself still uses the full window.
 */
export interface DelayEvent { iata: string; from: number; to: number; what: string; sourceUrl: string } // from/to: yyyymm, inclusive
export const DELAY_EVENTS: DelayEvent[] = [
  // closed 30 Mar 2026, so March (2 days affected) counts as a normal month
  { iata: "SFO", from: 202604, to: 202609, what: "Runway 1 Right closed for repaving and a stricter FAA arrival procedure (arrivals cut from 54 to 36 an hour)", sourceUrl: SFO_REPAVING },
];

const ROW_TEXT = (r: ContextRow) => `${r.iata} ${r.field}: ${r.note ?? r.value} (${r.verified ? "verified" : "reported, not verified"}, ${r.sourceUrl})`;

/** Facts for one airport, and which of them are not verified. Notes carry no fact. */
export function factsFor(rows: ContextRow[], iata: string): { facts: Facts; unverified: (keyof Facts)[]; notes: string[] } {
  const mine = rows.filter((r) => r.iata === iata);
  const facts: Record<string, number | boolean | string> = {};
  for (const r of mine) if (r.field !== "note") facts[r.field] = r.value;
  return {
    facts: facts as Facts,
    unverified: mine.filter((r) => r.field !== "note" && !r.verified).map((r) => r.field as keyof Facts),
    notes: mine.map(ROW_TEXT),
  };
}
