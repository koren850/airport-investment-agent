// Sensitivity: does the ranking survive other reasonable weights, and other cut-offs (multipliers, airside thresholds, verdict limits)?
// Pure scoring, no model, deterministic.
// Run: npm run sensitivity      Prints two markdown tables (the ones in docs/scoring.md, summarised in DESIGN.md 4.8).
import { join } from "node:path";
import { isEntryScript } from "../src/cli/entry.js";
import { nodeStore } from "../src/cli/nodeStore.js";
import { loadMetrics, type MetricsRow } from "../src/core/data/metrics.js";
import { statesOf } from "../src/core/data/regions.js";
import { CUTOFFS, FLAGS, WEIGHTS, type Cutoffs, type Flag, type Weights } from "../src/core/scoring/config.js";
import { normaliseWeights, rankAirports, type ScoreResult } from "../src/core/scoring/score.js";

/** A named set of weights to rank with. `w` is already normalised (see set). */
export interface WeightSet {
  id: string;
  label: string;
  w: Weights;
}
/** One weight set. All five weights are given, so normaliseWeights scales them to sum 1: "no size prior" is the base weights with size 0, scaled up. */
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

/** A set of airports that is ranked on its own: a label, and the test that picks its rows. */
export interface Group {
  id: string;
  label: string;
  pick: (r: MetricsRow) => boolean;
}
/**
 * The three groups the weights table reports: New England with every hub class, and the national small and medium hubs.
 * analyseCutoffs uses the first one for its New England list.
 */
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
/** The airports of `rows` that get a score under these weights and cut-offs, best first. Equal values are ordered by code, so the order is fixed. */
const rank = (rows: MetricsRow[], w: Weights, cut: Cutoffs = CUTOFFS): ScoreResult[] =>
  rankAirports(rows, { weights: w, cutoffs: cut })
    .filter((r) => r.score !== null)
    .sort((a, b) => value(b) - value(a) || a.iata.localeCompare(b.iata));

/** One group under one weight set: its top 5, and how close its ranking stays to the base ranking (tau, overlap). */
export interface Cell {
  top5: { iata: string; score: number }[];
  tau: number;
  overlap: number;
}
/** What analyse returns: cells[group id][weight set id], and how many airports each group compared. */
export interface Analysis {
  cells: Record<string, Record<string, Cell>>;
  sizes: Record<string, number>;
}
/**
 * The weights question: ranks each group under every weight set and compares each ranking with the base one (the first set).
 * Only airports that have a score under every set are compared, so tau always sees the same airports.
 * `overlap` is how many of the base top 5 are in this set's top 5.
 */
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

/** The weights table as markdown, one row per weight set. The base row shows "-" for tau and top-5: it is what the others are compared with. */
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

// ---- cut-offs ---------------------------------------------------------------------------------------
/** One cut-off variation: what was changed (`label`), its new value as text, and the full cut-offs to score with. */
export interface CutoffSet {
  label: string;
  value: string;
  cut: Cutoffs;
}
const STEP = 0.2; // multipliers and airside thresholds move by a fifth
const VERDICT_STEP = 5; // verdict limits move by 5 points
const flagsAt = (x: number) => (Object.keys(FLAGS) as Flag[]).filter((id) => FLAGS[id].x === x);
/** The flags that share factor x, all scaled by k (never above 1). */
const scaled = (x: number, k: number): CutoffSet => {
  const to = Math.min(1, Math.round(x * k * 100) / 100);
  return {
    label: `x${x.toFixed(2)} flags (${flagsAt(x).join(", ")})`,
    value: to.toFixed(2),
    cut: { ...CUTOFFS, x: { ...CUTOFFS.x, ...Object.fromEntries(flagsAt(x).map((id) => [id, to])) } },
  };
};
// The base values, then one variation each: the two airside thresholds scaled by k, and both verdict limits moved by d points.
const { nasMinPerArrival: NAS, arrDelayRate: RATE } = CUTOFFS.airside;
const { strong: STRONG, watch: WATCH } = CUTOFFS.verdict;
const nas = (k: number): CutoffSet => ({
  label: "airside: NAS delay minutes per arrival",
  value: (NAS * k).toFixed(1),
  cut: { ...CUTOFFS, airside: { ...CUTOFFS.airside, nasMinPerArrival: NAS * k } },
});
const rate = (k: number): CutoffSet => ({
  label: "airside: share of arrivals late",
  value: `${Math.round(RATE * k * 100)}%`,
  cut: { ...CUTOFFS, airside: { ...CUTOFFS.airside, arrDelayRate: RATE * k } },
});
const verdicts = (d: number): CutoffSet => ({
  label: "verdict limits (Strong / Watchlist)",
  value: `${STRONG + d} / ${WATCH + d}`,
  cut: { ...CUTOFFS, verdict: { ...CUTOFFS.verdict, strong: STRONG + d, watch: WATCH + d } },
});
/** Every variation reads its base value from config.ts, so the table cannot drift from the code. */
export const CUTOFF_SETS: CutoffSet[] = [
  ...[0.7, 0.75].flatMap((x) => [scaled(x, 1 - STEP), scaled(x, 1 + STEP)]),
  ...[nas, rate].flatMap((f) => [f(1 - STEP), f(1 + STEP)]),
  verdicts(-VERDICT_STEP),
  verdicts(VERDICT_STEP),
];

/** Large and medium hubs. */
const isBig = (r: { hub: string }) => r.hub === "L" || r.hub === "M";
/** One row of the cut-offs table: for one variation, how many base members left a list or got another verdict. */
export interface CutoffRow {
  label: string;
  value: string;
  top10Replaced: number;
  top10Verdict: number;
  ne3Replaced: number;
  ne3Verdict: number;
  bigVerdict: number;
}
/** What analyseCutoffs returns: the base lists (airport codes), how many large and medium hubs were ranked, and one row per variation. */
export interface CutoffAnalysis {
  baseTop10: string[];
  baseNe3: string[];
  big: number;
  rows: CutoffRow[];
}
/**
 * For each cut-off variation: how many of the base national top 10 (large and medium hubs, the classes the flags act on) and of the
 * base New England top 3 (all classes) leave the list or get another verdict, and how many large and medium hubs get another verdict.
 */
export function analyseCutoffs(rows: MetricsRow[]): CutoffAnalysis {
  const bigHubs = rows.filter(isBig);
  const newEngland = rows.filter(GROUPS[0]!.pick);
  const base = { big: rank(bigHubs, WEIGHTS), ne: rank(newEngland, WEIGHTS) };
  const top = { big: base.big.slice(0, 10), ne: base.ne.slice(0, 3) };
  /** Of `list` (base results): how many are missing from the first `list.length` places of `now`, and how many have another verdict in `now`. */
  const compare = (list: ScoreResult[], now: ScoreResult[]) => {
    const head = new Set(now.slice(0, list.length).map((r) => r.iata));
    const verdictNow = new Map(now.map((r) => [r.iata, r.verdict]));
    return {
      replaced: list.filter((b) => !head.has(b.iata)).length,
      newVerdict: list.filter((b) => verdictNow.get(b.iata) !== b.verdict).length,
    };
  };
  const out = CUTOFF_SETS.map((cs): CutoffRow => {
    const now = { big: rank(bigHubs, WEIGHTS, cs.cut), ne: rank(newEngland, WEIGHTS, cs.cut) };
    const top10 = compare(top.big, now.big);
    const ne3 = compare(top.ne, now.ne);
    return {
      label: cs.label,
      value: cs.value,
      top10Replaced: top10.replaced,
      top10Verdict: top10.newVerdict,
      ne3Replaced: ne3.replaced,
      ne3Verdict: ne3.newVerdict,
      bigVerdict: compare(base.big, now.big).newVerdict,
    };
  });
  return { baseTop10: top.big.map((r) => r.iata), baseNe3: top.ne.map((r) => r.iata), big: base.big.length, rows: out };
}

/** The cut-offs table as markdown, with a note under it that states the base values and what the columns mean. */
export function cutoffMarkdown(a: CutoffAnalysis): string {
  const lines = [
    "| Cut-off varied | Value | Top 10: replaced | Top 10: new verdict | NE top 3: replaced | NE top 3: new verdict | Large and medium hubs with a new verdict |",
    "|---|---|---|---|---|---|---|",
    ...a.rows.map(
      (r) =>
        `| ${r.label} | ${r.value} | ${r.top10Replaced}/10 | ${r.top10Verdict}/10 | ${r.ne3Replaced}/3 | ${r.ne3Verdict}/3 | ${r.bigVerdict}/${a.big} |`,
    ),
    "",
    `Base: x0.70 and x0.75 multipliers, airside test ${NAS.toFixed(1)} NAS minutes and ${Math.round(RATE * 100)}% of arrivals late, verdict limits ${STRONG} / ${WATCH}; production weights. ` +
      `Top 10 = the ${a.big} large and medium hubs ranked together (${a.baseTop10.join(", ")}); NE top 3 = New England, all hub classes (${a.baseNe3.join(", ")}). ` +
      `replaced = base members that leave the list; new verdict = base members whose verdict text changes. Places are decided on unrounded scores.`,
  ];
  return lines.join("\n");
}

/** Loads the metrics from the serving database and prints both tables. */
async function main() {
  const rows = await loadMetrics(nodeStore(process.env.SERVING_PATH ?? join(import.meta.dirname, "../data/serving.sqlite")));
  console.log(markdown(analyse(rows)));
  console.log("\n" + cutoffMarkdown(analyseCutoffs(rows)));
}
if (isEntryScript(import.meta.url)) await main();
