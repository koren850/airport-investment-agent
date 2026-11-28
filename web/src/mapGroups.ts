import type { RankedRow } from "./types.js";

export const GROUPS = [
  { id: "strong", label: "Strong candidate", color: "#1a7f37" },
  { id: "watch", label: "Watchlist", color: "#e8a200" },
  { id: "low", label: "Low priority", color: "#8a8f98" },
  { id: "airside", label: "Airside constrained", color: "#7b3fa0" },
  { id: "law", label: "Cap, curfew or slots", color: "#d1242f" },
  { id: "other", label: "Not now or not ranked", color: "#c4c9d0" },
];

/** The colour group of a row, from the verdict rule the scoring returned. */
export function groupOf(r: Pick<RankedRow, "rule">): string {
  switch (r.rule) {
    case "strong": return "strong";
    case "watch": case "strong_dampened": return "watch";
    case "low": return "low";
    case "airside": return "airside";
    case "law": return "law";
    default: return "other";
  }
}
export const groupFor = (r: Pick<RankedRow, "rule">) => GROUPS.find((g) => g.id === groupOf(r))!;

/** Rows that have no dot because they lie outside the map (territories) or have no coordinates. */
export const offMap = (rows: RankedRow[], locate: (lat: number, lon: number) => unknown) =>
  rows.filter((r) => r.lat === undefined || r.lon === undefined || !locate(r.lat, r.lon)).map((r) => r.iata);
