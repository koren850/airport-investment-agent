import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { nodeStore } from "../src/cli/nodeStore.js";
import type { DataStore } from "../src/core/data/store.js";
import { airportTools } from "../src/core/tools/airportTools.js";
import { type OverviewData, toOverview } from "../web/src/national.js";
import type { RankedRow } from "../web/src/types.js";

// Writes web/public/overview.json: the scoring inputs of every hub airport, for the landing page of the web UI.
// The page scores them in the browser with the core scoring code, so the file holds inputs only: it is stale when the data, the seed list or the scorer's inputs change.
// Run after `npm run data:serve`; test/web/overview.test.ts fails while the file is out of date.

export const OVERVIEW_FILE = join(import.meta.dirname, "../web/public/overview.json");
const SERVING = process.env.SERVING_PATH ?? join(import.meta.dirname, "../data/serving.sqlite");

/** The inputs of the nationwide score_airports result with every hub class. */
export async function buildOverview(data: DataStore = nodeStore(SERVING)): Promise<OverviewData> {
  const tool = airportTools().find((t) => t.name === "score_airports")!;
  const out = (await tool.run(tool.schema.parse({ minHub: "N" }) as never, { data })) as { full: { rows: RankedRow[] } };
  return toOverview(out.full.rows);
}

/** One airport per line: small, and a data change shows as the lines that changed. */
export const serialise = (o: OverviewData) => `{"airports":[\n${o.airports.map((a) => JSON.stringify(a)).join(",\n")}\n]}\n`;

export const readOverview = (): OverviewData => JSON.parse(readFileSync(OVERVIEW_FILE, "utf8")) as OverviewData;

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const overview = await buildOverview();
  writeFileSync(OVERVIEW_FILE, serialise(overview));
  console.log(`${OVERVIEW_FILE}: ${overview.airports.length} airports`);
}
