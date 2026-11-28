import type { ToolDef } from "../../core/agent/tools.js";
import { AuditLog, type DataStore } from "../../core/index.js";

interface Row { iata: string; name: string; hub: string; score: number | null; range: string | null; confidence: number; verdict: string; flags: string[]; reported: string[]; boardings2025: number; addedBoardingsTo2035: number }
const HUBS: Record<string, string> = { L: "Large hubs", M: "Medium hubs", S: "Small hubs", N: "Non-hubs" };

/** "growth=0.4,mix=0.1" -> { growth: 0.4, mix: 0.1 }. Unknown names and bad numbers fail in the tool's schema. */
function parseWeights(text?: string): Record<string, number> | undefined {
  if (!text) return undefined;
  return Object.fromEntries(text.split(",").map((pair) => { const [k = "", v = ""] = pair.split("="); return [k.trim(), v.trim() === "" ? NaN : Number(v)]; }));
}

/** airport score --region new-england | --state CA | --airports SNA,BOS [--min-hub S] [--sort enplanements] [--weights growth=0.4,...]: the ranking as a table, grouped by hub class. */
export async function scoreCommand(tools: ToolDef[], data: DataStore, opts: Record<string, string | boolean | undefined>): Promise<void> {
  const tool = tools.find((t) => t.name === "score_airports")!;
  const input = tool.schema.parse({ region: opts.region, state: opts.state, airports: (opts.airports as string | undefined)?.split(","), minHub: opts["min-hub"], sortBy: opts.sort, weights: parseWeights(opts.weights as string | undefined) });
  const out = (await tool.run(input, { data, audit: new AuditLog() })) as { full: { rows: Row[]; minHub: string }; assumptions: string[] };
  for (const hub of Object.keys(HUBS)) {
    const rows = out.full.rows.filter((r) => r.hub === hub);
    if (!rows.length) continue;
    console.log(`\n${HUBS[hub]}`);
    for (const r of rows) {
      const note = [...r.flags.map((f) => (r.reported.includes(f) ? `${f} (reported)` : f))].join(", ");
      console.log(
        `  ${r.iata}  ${String(r.score ?? "-").padStart(3)} (${(r.range ?? "-").padEnd(5)})  conf ${r.confidence.toFixed(2)}  +${r.addedBoardingsTo2035.toLocaleString("en-US").padStart(10)} boardings by 2035  ${r.verdict}${note ? `  [${note}]` : ""}`,
      );
    }
  }
  console.log(`\n${out.assumptions.map((a) => `- ${a}`).join("\n")}`);
}
