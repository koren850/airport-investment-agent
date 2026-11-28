// Weight sensitivity: does the ranking survive other reasonable weights? Pure scoring, no model, deterministic.
// Run: npm run sensitivity      Prints a markdown table (the one in DESIGN.md 4.8).
import { join } from "node:path";
import { nodeStore } from "../src/cli/nodeStore.js";
import { loadMetrics, type MetricsRow } from "../src/core/data/metrics.js";
import { statesOf } from "../src/core/data/regions.js";
import { WEIGHTS, type Weights } from "../src/core/scoring/config.js";
import { normaliseWeights, rankAirports, type ScoreResult } from "../src/core/scoring/score.js";

export interface WeightSet {
  id: string;
  label: string;
  w: Weights;
}
const set = (id: string, label: string, w: Weights): WeightSet => ({ id, label, w: normaliseWeights(w) });

/** The first set is the production weights, read from config.ts, so the doc cannot drift from the code. */
export const WEIGHT_SETS: WeightSet[] = [
  set("base", "base (30/30/15/15/10)", { ...WEIGHTS }),
  set("growth", "growth-heavy (45/25/10/10/10)", { growth: 0.45, pressure: 0.25, scale: 0.1, mix: 0.1, size: 0.1 }),
  set("pressure", "pressure-heavy (20/45/15/10/10)", { growth: 0.2, pressure: 0.45, scale: 0.15, mix: 0.1, size: 0.1 }),
  set("scale", "scale-heavy (25/25/30/10/10)", { growth: 0.25, pressure: 0.25, scale: 0.3, mix: 0.1, size: 0.1 }),
  set("equal", "equal (20/20/20/20/20)", { growth: 0.2, pressure: 0.2, scale: 0.2, mix: 0.2, size: 0.2 }),
  set("nosize", "no size prior (renormalised)", { ...WEIGHTS, size: 0 }),
];

export interface Group {
  id: string;
  label: string;
  pick: (r: MetricsRow) => boolean;
}
export const GROUPS: Group[] = [
  { id: "ne", label: "New England (all hub classes)", pick: (r) => !!r.state && !!statesOf("new-england")?.includes(r.state) },
  { id: "S", label: "National small hubs", pick: (r) => r.hub === "S" },
  { id: "M", label: "National medium hubs", pick: (r) => r.hub === "M" },
];

/**
 * Kendall tau-b between two score vectors over the same airports (ties in either vector are handled).
 * Throws on vectors of different length or fewer than 2 airports: a correlation of nothing is not 1.
 */
export function kendallTau(x: number[], y: number[]): number {
  if (x.length !== y.length) throw new Error(`kendallTau needs the same airports in both rankings (${x.length} vs ${y.length})`);
  const n = x.length;
  if (n < 2) throw new Error("kendallTau needs at least 2 airports");
  let s = 0,
    tx = 0,
    ty = 0;
  for (let i = 0; i < n; i++)
    for (let j = i + 1; j < n; j++) {
      const dx = Math.sign(x[j]! - x[i]!),
        dy = Math.sign(y[j]! - y[i]!);
      s += dx * dy;
      if (dx !== 0) tx++;
      if (dy !== 0) ty++;
    }
  const d = Math.sqrt(tx * ty);
  return d === 0 ? 0 : s / d;
}

/** Ranking value: unrounded base x multiplier, so a tie in the rounded score does not decide a place. */
const value = (r: ScoreResult) => r.base * r.multiplier;
const rank = (rows: MetricsRow[], w: Weights): ScoreResult[] =>
  rankAirports(rows, w)
    .filter((r) => r.score !== null)
    .sort((a, b) => value(b) - value(a) || a.iata.localeCompare(b.iata));

export interface Cell {
  top5: { iata: string; score: number }[];
  tau: number;
  overlap: number;
}
export interface Analysis {
  cells: Record<string, Record<string, Cell>>;
  sizes: Record<string, number>;
}
export function analyse(rows: MetricsRow[]): Analysis {
  const cells: Analysis["cells"] = {};
  const sizes: Analysis["sizes"] = {};
  for (const g of GROUPS) {
    const members = rows.filter(g.pick);
    const ranked = WEIGHT_SETS.map((ws) => rank(members, ws.w));
    // only airports scored under every set are compared, so tau always sees the same airports
    const common = new Set(ranked[0]!.map((r) => r.iata).filter((c) => ranked.every((rk) => rk.some((r) => r.iata === c))));
    sizes[g.id] = common.size;
    const baseTop = ranked[0]!.slice(0, 5).map((r) => r.iata);
    const baseVal = new Map(ranked[0]!.map((r) => [r.iata, value(r)]));
    cells[g.id] = {};
    WEIGHT_SETS.forEach((ws, k) => {
      const rk = ranked[k]!.filter((r) => common.has(r.iata));
      cells[g.id]![ws.id] = {
        top5: rk.slice(0, 5).map((r) => ({ iata: r.iata, score: r.score as number })),
        tau: kendallTau(
          rk.map((r) => baseVal.get(r.iata)!),
          rk.map(value),
        ),
        overlap: rk.slice(0, 5).filter((r) => baseTop.includes(r.iata)).length,
      };
    });
  }
  return { cells, sizes };
}

export function markdown({ cells: res, sizes }: Analysis): string {
  const lines: string[] = [];
  const top = (c: Cell) => c.top5.map((t) => `${t.iata} ${t.score}`).join(", ");
  lines.push("| Weights | New England top 5 | NE tau | NE top-5 | Small hubs tau | Small top-5 | Medium hubs tau | Medium top-5 |");
  lines.push("|---|---|---|---|---|---|---|---|");
  for (const ws of WEIGHT_SETS) {
    const [ne, s, m] = [res.ne![ws.id]!, res.S![ws.id]!, res.M![ws.id]!];
    const t = (c: Cell) => (ws.id === "base" ? "-" : c.tau.toFixed(2));
    const o = (c: Cell) => (ws.id === "base" ? "-" : `${c.overlap}/5`);
    lines.push(`| ${ws.label} | ${top(ne)} | ${t(ne)} | ${o(ne)} | ${t(s)} | ${o(s)} | ${t(m)} | ${o(m)} |`);
  }
  lines.push(
    "",
    `Airports ranked: New England ${sizes.ne}, small hubs ${sizes.S}, medium hubs ${sizes.M}. tau = Kendall tau-b of the full ranking vs base, on unrounded scores (so ties in the rounded score do not count as order); top-5 = how many of the base top 5 stay in the top 5. Places are decided on unrounded scores, so two airports shown with the same score are still in a fixed order.`,
  );
  return lines.join("\n");
}

async function main() {
  const rows = await loadMetrics(nodeStore(process.env.SERVING_PATH ?? join(import.meta.dirname, "../data/serving.sqlite")));
  console.log(markdown(analyse(rows)));
}
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) await main();
