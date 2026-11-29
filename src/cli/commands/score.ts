// The "score" command: runs the score_airports tool without a model and prints the ranking as a table.

import type { ToolDef } from "../../core/agent/tools.js";
import type { DataStore } from "../../core/index.js";
import { WEIGHTS } from "../../core/scoring/config.js";

/** The fields of a score_airports row (from `full`) that the table prints. */
interface ScoreTableRow {
  iata: string;
  name: string;
  hub: string;
  score: number | null;
  range: string | null;
  confidence: number;
  verdict: string;
  flags: string[];
  reported: string[];
  boardings2025: number;
  addedBoardingsTo2035: number;
}
/** "+1,234" or "-1,825": a falling forecast keeps its minus sign and gets no plus. */
export const signed = (n: number): string => `${n < 0 ? "-" : "+"}${Math.abs(n).toLocaleString("en-US")}`;
const HUBS: Record<string, string> = { L: "Large hubs", M: "Medium hubs", S: "Small hubs", N: "Non-hubs" };

const WEIGHT_NAMES = Object.keys(WEIGHTS);
/** The command-line flag behind each field of the tool's input, for error messages. */
const FLAG_OF: Record<string, string> = {
  region: "--region",
  state: "--state",
  airports: "--airports",
  minHub: "--min-hub",
  sortBy: "--sort",
  weights: "--weights",
};

/** "growth=0.4,mix=0.1" -> { growth: 0.4, mix: 0.1 }. Weights are re-scaled to sum 1 by the tool. A bad pair is an error with a readable message. */
export function parseWeights(text?: string): Record<string, number> | undefined {
  if (!text) return undefined;
  const out: Record<string, number> = {};
  for (const pair of text.split(",")) {
    const [k = "", v = ""] = pair.split("=").map((x) => x.trim());
    if (!WEIGHT_NAMES.includes(k))
      throw new Error(`--weights: "${k || pair}" is not a weight. Use ${WEIGHT_NAMES.join(", ")} (for example growth=0.4,mix=0.1).`);
    if (k in out) throw new Error(`--weights: "${k}" is given twice.`);
    const n = Number(v);
    if (v === "" || !Number.isFinite(n) || n < 0 || n > 1) throw new Error(`--weights: ${k} must be a number from 0 to 1, not "${v}".`);
    out[k] = n;
  }
  return out;
}

/** airport score --region new-england | --state CA | --airports SNA,BOS [--min-hub S] [--sort enplanements] [--weights growth=0.4,...]: the ranking as a table, grouped by hub class. */
export async function scoreCommand(tools: ToolDef[], data: DataStore, opts: Record<string, string | boolean | undefined>): Promise<void> {
  const tool = tools.find((t) => t.name === "score_airports")!;
  const parsed = tool.schema.safeParse({
    region: opts.region,
    state: opts.state,
    airports: (opts.airports as string | undefined)?.split(","),
    minHub: opts["min-hub"],
    sortBy: opts.sort,
    weights: parseWeights(opts.weights as string | undefined),
  });
  // one line per refused flag, named as it was typed: "--sort: Invalid option: ..."
  if (!parsed.success)
    throw new Error(parsed.error.issues.map((i) => `${FLAG_OF[String(i.path[0])] ?? i.path.join(".")}: ${i.message}`).join("\n"));
  const out = (await tool.run(parsed.data, { data })) as { full: { rows: ScoreTableRow[]; minHub: string }; assumptions: string[] };
  for (const hub of Object.keys(HUBS)) {
    const rows = out.full.rows.filter((r) => r.hub === hub);
    if (!rows.length) continue;
    console.log(`\n${HUBS[hub]}`);
    for (const r of rows) {
      const note = [...r.flags.map((f) => (r.reported.includes(f) ? `${f} (reported)` : f))].join(", ");
      console.log(
        `  ${r.iata}  ${String(r.score ?? "-").padStart(3)} (${(r.range ?? "-").padEnd(5)})  conf ${r.confidence.toFixed(2)}  ${signed(r.addedBoardingsTo2035).padStart(11)} boardings by 2035  ${r.verdict}${note ? `  [${note}]` : ""}`,
      );
    }
  }
  console.log(`\n${out.assumptions.map((a) => `- ${a}`).join("\n")}`);
}
