import type { Row } from "./types.js";

export const GROUPS = [
  { id: "strong", label: "Strong candidate", color: "#1a7f37" },
  { id: "watch", label: "Watchlist", color: "#e8a200" },
  { id: "low", label: "Low priority", color: "#8a8f98" },
  { id: "airside", label: "Airside constrained", color: "#7b3fa0" },
  { id: "law", label: "Cap or curfew", color: "#d1242f" },
  { id: "other", label: "Not now or not ranked", color: "#c4c9d0" },
];
/** The colour group of a row, from the same verdict the table shows. */
export function groupOf(r: Pick<Row, "verdict" | "type">): string {
  if (r.verdict === "Strong candidate") return "strong";
  if (r.verdict === "Watchlist") return "watch";
  if (r.verdict === "Low priority") return "low";
  if (r.type === "airside") return "airside";
  if (r.type === "constrained-by-law") return "law";
  return "other";
}
