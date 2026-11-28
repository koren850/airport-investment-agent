import type { Facts } from "../scoring/score.js";

// A short, hand-made list of facts the public datasets do not have: legal caps, curfews, new terminals.
// A row with verified: false is shown as "reported" and never changes a score. Set true only after
// reading the primary source (sourceUrl). An airport that is not on this list may still have such a fact.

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

export const SEED_CONTEXT: ContextRow[] = [
  {
    iata: "SNA", field: "capUtil", value: 0.91, asOf: "2025",
    sourceUrl: "https://www.ocair.com/about/administration/settlement-agreement/settlement-agreement-faqs", quality: "secondary", verified: false,
    note: "11,369,865 passengers in 2025 against a 12.5M cap for 2026-2030 (reported)",
  },
  {
    iata: "SNA", field: "curfew", value: true, asOf: "2026",
    sourceUrl: "https://www.ocair.com/about/administration/settlement-agreement/settlement-agreement-faqs", quality: "secondary", verified: false,
    note: "no departures after 22:00, no arrivals after 23:00 (reported)",
  },
  {
    iata: "BOS", field: "projectYear", value: 2023, asOf: "2023",
    sourceUrl: "https://www.massport.com", quality: "secondary", verified: false, note: "Terminal E expansion, 4 gates (reported)",
  },
  {
    iata: "SFO", field: "note", value: "runways 750 ft apart; 2026 arrival-rate cuts (reported)", asOf: "2026",
    sourceUrl: "https://www.faa.gov", quality: "secondary", verified: false,
  },
];

export const ROW_TEXT = (r: ContextRow) => `${r.iata} ${r.field}: ${r.note ?? r.value} (${r.verified ? "verified" : "reported, not verified"}, ${r.sourceUrl})`;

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
