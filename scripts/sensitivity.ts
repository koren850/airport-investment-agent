// Weight sensitivity: does the ranking survive other reasonable weights? Pure scoring, no model, deterministic.
// Run: npm run sensitivity      Prints a markdown table (the one in DESIGN.md 4.8).
import { join } from "node:path";
import { nodeStore } from "../src/cli/nodeStore.js";
import { loadMetrics, type MetricsRow } from "../src/core/data/metrics.js";
import { statesOf } from "../src/core/data/regions.js";
import { WEIGHTS, type Weights } from "../src/core/scoring/config.js";
import { normaliseWeights, rankAirports, type ScoreResult } from "../src/core/scoring/score.js";

export interface WeightSet { id: string; label: string; w: Weights }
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

export interface Group { id: string; label: string; pick: (r: MetricsRow) => boolean }
export const GROUPS: Group[] = [
  { id: "ne", label: "New England (all hub classes)", pick: (r) => !!r.state && !!statesOf("new-england")?.includes(r.state) },
  { id: "S", label: "National small hubs", pick: (r) => r.hub === "S" },
  { id: "M", label: "National medium hubs", pick: (r) => r.hub === "M" },
];

/** Kendall tau-a between two orderings of the same codes (ties in score are already broken by rankAirports). */
export function kendallTau(a: string[], b: string[]): number {
  const pos = new Map(b.map((c, i) => [c, i]));
  let s = 0;
  for (let i = 0; i < a.length; i++) for (let j = i + 1; j < a.length; j++) s += Math.sign(pos.get(a[j]!)! - pos.get(a[i]!)!);
  const n = a.length;
  return n < 2 ? 1 : (2 * s) / (n * (n - 1));
}

const rank = (rows: MetricsRow[], w: Weights): ScoreResult[] => rankAirports(rows, w).filter((r) => r.score !== null);

export interface Cell { top5: { iata: string; score: number }[]; tau: number; overlap: number }
export function analyse(rows: MetricsRow[]): Record<string, Record<string, Cell>> {
  const out: Record<string, Record<string, Cell>> = {};
  for (const g of GROUPS) {
    const members = rows.filter(g.pick);
    const base = rank(members, WEIGHT_SETS[0]!.w);
    const baseCodes = base.map((r) => r.iata);
    out[g.id] = {};
    for (const ws of WEIGHT_SETS) {
      const ranked = rank(members, ws.w);
      const codes = ranked.map((r) => r.iata);
      const common = baseCodes.filter((c) => codes.includes(c)); // same airports in both (data gaps can differ by weight)
      out[g.id]![ws.id] = {
        top5: ranked.slice(0, 5).map((r) => ({ iata: r.iata, score: r.score as number })),
        tau: kendallTau(common, codes.filter((c) => common.includes(c))),
        overlap: ranked.slice(0, 5).filter((r) => base.slice(0, 5).some((b) => b.iata === r.iata)).length,
      };
    }
  }
  return out;
}

export function markdown(res: ReturnType<typeof analyse>, sizes: Record<string, number>): string {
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
  lines.push("", `Airports ranked: New England ${sizes.ne}, small hubs ${sizes.S}, medium hubs ${sizes.M}. tau = Kendall rank correlation of the full ranking vs base; top-5 = how many of the base top 5 stay in the top 5.`);
  return lines.join("\n");
}

async function main() {
  const rows = await loadMetrics(nodeStore(process.env.SERVING_PATH ?? join(import.meta.dirname, "../data/serving.sqlite")));
  const sizes = Object.fromEntries(GROUPS.map((g) => [g.id, rows.filter(g.pick).length]));
  console.log(markdown(analyse(rows), sizes));
}
if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) await main();
