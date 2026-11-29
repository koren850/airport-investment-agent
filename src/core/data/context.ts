// The seed list: hand-checked facts per airport (caps, curfews, slots, new terminals) and the known temporary delay events.

import type { Facts } from "../scoring/score.js";

// A short, hand-made list of facts the public datasets do not have: legal caps, curfews, new terminals.
// A row with verified: false is shown as "reported" and never changes a score. Set true only after
// reading the primary source (sourceUrl). An airport that is not on this list may still have such a fact.
// These facts live in code, not in the database: changing a row needs a deploy, not a data migration.
// Notes are data for the number guard: every number written in a note (a date, an hour, a count) becomes a number the answer may use,
// so keep stray numbers out of note text. Digits inside a link do not count, and an exact 1 is never read as 100%.

/** One hand-made fact or note about one airport. */
export interface ContextRow {
  iata: string;
  // the fact this row sets, or "note" for context text that sets none
  field: keyof Facts | "note";
  value: number | boolean | string;
  // when the fact was true: a year or a year-month
  asOf: string;
  sourceUrl: string;
  quality: "primary" | "secondary";
  verified: boolean;
  // shown in place of the value in the line the tools return
  note?: string;
}

const FAA_SLOTS = "https://www.faa.gov/about/office_org/headquarters_offices/ato/service_units/systemops/perf_analysis/slot_administration";
const SFO_REPAVING = "https://www.flysfo.com/about/media/press-releases/sfo-runway-repaving-project-ahead-schedule-expected-reopen-early";

// Every verified row below was read at its sourceUrl on 2026-11-28. A row with verified: false says why in its comment.
export const SEED_CONTEXT: ContextRow[] = [
  {
    // The cap is in total passengers (MAP = million annual passengers), so the ratio uses total passengers, not boardings.
    // A forward-looking screen uses the cap in force now: 12.2M for 2026-2030, the level that applies whether or not the
    // conditions for 12.5M are met. Numerator: the latest full year (2025). Against 12.5M it is 0.91; against the 2025 cap (11.8M) it was 0.96.
    iata: "SNA", field: "capUtil", value: 0.932, asOf: "2026",
    sourceUrl: "https://www.ocair.com/about/administration/settlement-agreement/key-provisions-settlement-agreement", quality: "primary", verified: true,
    note: "11,369,865 total passengers in 2025 (https://www.ocair.com/news/2026/01/22/statistics-december-2025) against the 12.2M cap in force for 2026-2030 = 93.2% of the cap. " +
      "Both figures count total passengers (arrivals and departures), not boardings. " +
      "The cap is 12.5M instead only if 11.21M was served in 2021-2025 and mitigation conditions are met (then 91%). The cap in force through 2025 was 11.8M (96%).",
  },
  {
    iata: "SNA", field: "curfew", value: true, asOf: "2026",
    sourceUrl: "https://www.ocair.com/about/administration/access-noise/reports-resources/", quality: "primary", verified: true,
    note: "commercial departures prohibited 22:00-07:00 and commercial arrivals 23:00-07:00; on Sundays both run until 08:00",
  },
  {
    iata: "BOS", field: "projectYear", value: 2023, asOf: "2023",
    sourceUrl: "https://www.massport.com/media/newsroom/massport-elected-officials-celebrate-modernization-terminal-e-and-100-years", quality: "primary", verified: true,
    note: "Terminal E modernization: four new gates (12 to 16), construction completed in summer 2023",
  },
  // Recent terminal projects. Each opening date below is stated on the airport's or authority's own page (sourceUrl), read on 2026-11-28.
  // What counts: new gates or a new terminal. Not a checkpoint, a lounge, a garage or a renovation.
  // One rule for dates: projectYear is a year, so the source must give the opening year, either in a sentence or as the date stamp of a release
  // that says the project is open. The flag applies for RECENT_PROJECT_YEARS after that year (config.ts), whatever the size of the project.
  {
    // The Port Authority's release of 21 Oct 2025. Its .html page is drawn by script; .model.json is the same release from the same site as plain text.
    iata: "LGA", field: "projectYear", value: 2024, asOf: "2024",
    sourceUrl:
      "https://www.panynj.gov/port-authority/en/press-room/press-release-archives/2025-press-releases/" +
      "laguardia-airport-named-best-u-s--airport-for-the-second-consecu.model.json",
    quality: "primary", verified: true,
    note: "new Terminal C opened in June 2022 and was completed in 2024 (the source gives the year only)",
  },
  {
    iata: "SLC", field: "projectYear", value: 2026, asOf: "2026-10",
    sourceUrl: "https://slcairport.com/pressroom/news-releases/2026/touch-down-slc-international-airport-celebrates-the-end-of-an-era/", quality: "primary", verified: true,
    note: "the final section of Concourse B-east (seven gates) opened on 27 Oct 2026, the last phase of the airport rebuilt since 2020",
  },
  {
    iata: "MCI", field: "projectYear", value: 2023, asOf: "2023-02",
    sourceUrl: "https://flykc.com/newsroom/news-releases/new-40-gate-terminal-at-kansas-city-international-airport", quality: "primary", verified: true,
    note: "new single terminal with 40 gates opened on 28 Feb 2023",
  },
  {
    iata: "PIT", field: "projectYear", value: 2025, asOf: "2025-11",
    sourceUrl: "https://blueskypit.com/the-transformed-pit-has-arrived-live-updates-from-opening-day-milestones-farewell-to-the-old-terminal/", quality: "primary", verified: true,
    note: "new landside terminal opened on 18 Nov 2025",
  },
  {
    iata: "PDX", field: "projectYear", value: 2024, asOf: "2024-08",
    sourceUrl: "https://www.flypdx.com/Newsroom/the-local-est-airport-yet-the-new-pdx-starts-opening-aug-14", quality: "primary", verified: true,
    note: "new main terminal started opening on 14 Aug 2024; the airport says it has double the capacity",
  },
  {
    // A note, not a projectYear: recent_project means new gates or a new terminal (BOS, MCI: gates; PIT, PDX: a new terminal).
    // A security checkpoint is neither. Shown as context, factor 1.
    iata: "DEN", field: "note", asOf: "2025-08",
    value:
      "Great Hall programme: the East Security Checkpoint (17 lanes) opened on 5 Aug 2025, after the West checkpoint in Feb 2024; " +
      "this is security processing capacity, not new gates, so it is not counted as a recent project",
    sourceUrl: "https://www.flydenver.com/press-release/den-celebrates-opening-of-east-security-checkpoint/", quality: "primary", verified: true,
  },
  {
    iata: "MCO", field: "projectYear", value: 2026, asOf: "2026-07",
    sourceUrl: "https://flymco.com/media/press-releases/item/orlando-international-airport-opens-new-wing-at-terminal-c-as-virgin-atlantic-moves-operations/", quality: "primary", verified: true,
    note: "a new wing of Terminal C with more gates opened (release of 1 Jul 2026); Terminal C itself opened in 2022 with 15 gates (https://web.goaa.aero/airport-business/mcohistory/)",
  },
  {
    iata: "IAD", field: "projectYear", value: 2026, asOf: "2026-11",
    sourceUrl: "https://www.mwaa.com/news/dulles-international-unveils-concourse-e", quality: "primary", verified: true,
    note: "Concourse E with 14 new gates began hosting flights on 10 Nov 2026",
  },
  {
    iata: "ORF", field: "projectYear", value: 2026, asOf: "2026-04",
    sourceUrl: "https://www.flyorf.com/wp-content/uploads/2026/04/04.17.2026-ORF-opens-three-new-gates-at-Concourse-A.docx-002.pdf", quality: "primary", verified: true,
    note: "a three-gate expansion of Concourse A opened (release of 17 Apr 2026)",
  },
  {
    // The opening date is the page's own date stamp ("Jul 8th, 2025") above "as of today, fully open": enough for a year (see the rule above).
    // The site answers a plain curl with a bot check; the page was read through a browser-like fetch.
    iata: "BNA", field: "projectYear", value: 2025, asOf: "2025-07",
    sourceUrl: "https://flynashville.com/news/concourse-d-extension-opens-to-passengers", quality: "primary", verified: true,
    note: "Concourse D extension with five new gates opened in July 2025",
  },
  {
    iata: "SAN", field: "projectYear", value: 2025, asOf: "2025-09",
    sourceUrl: "https://www.san.org/news-articles/its-official-new-terminal-1-opens-at-san/", quality: "primary", verified: true,
    note: "the first phase of the new Terminal 1 opened (release of 23 Sep 2025)",
  },
  {
    iata: "CLT", field: "projectYear", value: 2024, asOf: "2024-09",
    sourceUrl: "https://www.cltairport.com/news/stories/item/expanding-onwards-and-upwards/", quality: "primary", verified: true,
    note: "Concourse A Expansion Phase II with 10 new gates opened on 17 Sep 2024",
  },
  {
    iata: "SFO", field: "note", asOf: "2026",
    value:
      "parallel runways are only 750 ft apart (4,300 ft is needed for side-by-side arrivals in low visibility), " +
      "so arrivals drop from about 45 to about 36 an hour in poor weather",
    sourceUrl: "https://www.flysfo.com/about/airport-operations/policies-regulations/runway-constraints", quality: "primary", verified: true,
  },
  {
    iata: "SFO", field: "note", asOf: "2026-09",
    value:
      "temporary: a runway (One Right) was closed for repaving from 30 Mar 2026 and expected to reopen by 29 Sep 2026; " +
      "with a new FAA arrival procedure this cut arrivals from a maximum of 54 to 36 an hour, with 45-48 an hour expected after reopening",
    sourceUrl: SFO_REPAVING, quality: "primary", verified: true,
  },
  // Slot control: the FAA page names exactly these three US airports as the ones where it "uses runway slots to limit scheduled air traffic".
  // ORD, LAX, EWR and SFO are named there only for "a formal schedule review and approval process" (schedule-facilitated), which is not a slot limit.
  {
    iata: "JFK", field: "slot", value: true, asOf: "2026", sourceUrl: FAA_SLOTS, quality: "primary", verified: true,
    note: "FAA uses runway slots to limit scheduled air traffic (slot-controlled airport)",
  },
  {
    iata: "LGA", field: "slot", value: true, asOf: "2026", sourceUrl: FAA_SLOTS, quality: "primary", verified: true,
    note: "FAA uses runway slots to limit scheduled air traffic (slot-controlled airport)",
  },
  {
    iata: "DCA", field: "slot", value: true, asOf: "2026", sourceUrl: FAA_SLOTS, quality: "primary", verified: true,
    note: "FAA uses runway slots to limit scheduled air traffic (slot-controlled airport)",
  },
  // Legal limits set by a law or an ordinance for one airport (not the FAA slot programme above).
  {
    // A gate cap, not a passenger cap. The statute fixes the maximum at 20 (Public Law 109-352, section 5(a)); the City of Dallas
    // master plan briefing of 20 Aug 2025 shows the airport at 20 gates today and at 20 in every forecast year.
    // Scored as cap_near (x0.75), not cap_binds: passengers are not capped, and the same briefing forecasts more boardings through the same 20 gates.
    iata: "DAL", field: "gateCap", value: true, asOf: "2025-08",
    sourceUrl: "https://www.govinfo.gov/content/pkg/PLAW-109publ352/html/PLAW-109publ352.htm", quality: "primary", verified: true,
    note: "a gate cap, not a passenger cap: federal law (Wright Amendment Reform Act of 2006, section 5) says the gates " +
      "for passenger service at Love Field 'shall not exceed a maximum of 20 gates', " +
      "and the airport has 20 gates today, so no gate can be added; the City of Dallas calls the airport 'limited to 20 gates with demand outpacing original forecasts' " +
      "(master plan briefing of 20 Aug 2025, https://dallascityhall.com/government/citymanager/Documents/Council%20Materials/Dallas%20Love%20Field%20Master%20Plan.pdf)",
  },
  {
    // A city slot limit, not an FAA one. The count can rise or fall with the yearly noise budget; 41 is the floor.
    iata: "LGB", field: "slot", value: true, asOf: "2025-12",
    sourceUrl:
      "https://www.longbeach.gov/globalassets/city-manager/media-library/documents/memos-to-the-mayor-tabbed-file-list-folders/2025/" +
      "december-9--2025---long-beach-airport-air-carrier-noise-budget---noise-year-2024-2025",
    quality: "primary", verified: true,
    note: "the City of Long Beach noise ordinance (Municipal Code chapter 16.43) limits airline flights to 58 flight slots a day: " +
      "41 permanent and 17 supplemental, reviewed each year against a noise budget; " +
      "no slot was added for the 2024-2025 noise year, when airlines averaged 47 flights a day (city memo of 9 Dec 2025)",
  },
  {
    iata: "LGB", field: "curfew", value: true, asOf: "2026",
    sourceUrl: "https://www.longbeach.gov/lgb/community-information/noise-office/faq/", quality: "primary", verified: true,
    note: "airline flights must be scheduled between 07:00 and 22:00; a flight delayed to 22:00-23:00 by weather, air traffic or a mechanical issue is excused, and one after 23:00 is fined",
  },
  {
    iata: "SAN", field: "curfew", value: true, asOf: "2026",
    sourceUrl: "https://www.san.org/aircraft-noise/", quality: "primary", verified: true,
    note: "departures are prohibited between 23:30 and 06:30 (a nighttime noise curfew; the source names departures only)",
  },
];

/**
 * A temporary event that inflates part of the 12-month delay window. The tools show the arrival delay rate
 * with and without these months, and the score applies the airside flag only if its test also holds without them (score.ts).
 * An airport may have several events; all of them are excluded together.
 */
export interface DelayEvent {
  iata: string;
  from: number; // yyyymm, inclusive
  to: number;
  what: string;
  sourceUrl: string;
}
/** The known events. An airport with no event here is scored on its whole window. */
export const DELAY_EVENTS: DelayEvent[] = [
  {
    // closed 30 Mar 2026, so March (2 days affected) counts as a normal month
    iata: "SFO", from: 202604, to: 202609, sourceUrl: SFO_REPAVING,
    what: "a runway closed for repaving and a stricter FAA arrival procedure (arrivals cut from 54 to 36 an hour)",
  },
];

/** One row as the line the tools show: what it says, whether it was verified, and where it was read. */
const rowText = (r: ContextRow) =>
  `${r.iata} ${r.field}: ${r.note ?? r.value} (${r.verified ? "verified" : "reported, not verified"}, ${r.sourceUrl})`;

/** Facts for one airport, and which of them are not verified. Notes carry no fact. */
export function factsFor(rows: ContextRow[], iata: string): { facts: Facts; unverified: (keyof Facts)[]; notes: string[] } {
  const mine = rows.filter((r) => r.iata === iata);
  const facts: Record<string, number | boolean | string> = {};
  for (const r of mine) if (r.field !== "note") facts[r.field] = r.value;
  return {
    facts: facts as Facts,
    unverified: mine.filter((r) => r.field !== "note" && !r.verified).map((r) => r.field as keyof Facts),
    notes: mine.map(rowText),
  };
}

/** What the hand-made list covers, as numbers: returned as data by score_airports, so an answer may quote them. */
export interface SeedCoverage {
  airports: number; // airports with at least one row, a fact or only a note
  rows: number;
  verified: number; // rows read at their primary source
  projectAirports: number; // airports with a recent-project row: the only ones where "no recent project" was checked
}
const airportsOf = (rows: ContextRow[]) => [...new Set(rows.map((r) => r.iata))];
const projectAirports = (rows: ContextRow[]) => airportsOf(rows.filter((r) => r.field === "projectYear"));
/** The counts over the seed list (see SeedCoverage). */
export const seedCoverage = (rows: ContextRow[] = SEED_CONTEXT): SeedCoverage => ({
  airports: airportsOf(rows).length,
  rows: rows.length,
  verified: rows.filter((r) => r.verified).length,
  projectAirports: projectAirports(rows).length,
});

/**
 * One line for every ranking, so "no flag" is never read as "no such fact". Its numbers are the ones in seedCoverage().
 * Recent projects get their own count: the list knows them for a few airports only, and any other airport may have opened capacity too.
 */
export function seedCoverageLine(rows: ContextRow[] = SEED_CONTEXT): string {
  const c = seedCoverage(rows);
  return (
    `Caps, curfews, slot control, recent projects and context notes come from a hand-made list of ${c.airports} airports (${airportsOf(rows).join(", ")}); ` +
    (c.verified < c.rows ? `${c.verified} of its ${c.rows} rows were` : `each of its ${c.rows} rows was`) +
    ` checked against its primary source, and a row marked unverified is shown as "reported" and does not change a score. ` +
    `Recent projects are known for ${c.projectAirports} airports (${projectAirports(rows).join(", ")}): ` +
    `an airport not on the list may still have a new terminal, a cap or a curfew.`
  );
}
