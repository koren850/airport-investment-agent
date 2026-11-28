import type { RankedRow } from "./types.js";

// The colours live in styles.css: .pill-<id> for the table, .dot-<id> for the map, .swatch-<id> for the legend.
// The names shown are in labels.ts (`groups`), in the answer's language.
export const GROUPS = [{ id: "strong" }, { id: "watch" }, { id: "low" }, { id: "airside" }, { id: "law" }, { id: "other" }] as const;
export type GroupId = (typeof GROUPS)[number]["id"];

/** The colour group of a row, from the verdict rule the scoring returned. */
export function groupOf(r: Pick<RankedRow, "rule">): GroupId {
  switch (r.rule) {
    case "strong":
      return "strong";
    case "watch":
    case "strong_dampened":
      return "watch";
    case "low":
      return "low";
    case "airside":
      return "airside";
    case "law":
      return "law";
    default:
      return "other";
  }
}

/** Rows that have no dot because they lie outside the map (territories) or have no coordinates. */
export const offMap = (rows: RankedRow[], locate: (lat: number, lon: number) => unknown) =>
  rows.filter((r) => r.lat === undefined || r.lon === undefined || !locate(r.lat, r.lon)).map((r) => r.iata);
