// npm run data:overview: writes the data file of the web UI's landing page from the serving database.
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { isEntryScript } from "../src/cli/entry.js";
import { nodeStore } from "../src/cli/nodeStore.js";
import type { DataStore } from "../src/core/data/store.js";
import { airportTools } from "../src/core/tools/airportTools.js";
import { type OverviewData, toOverview } from "../web/src/national.js";
import type { RankedRow } from "../web/src/types.js";

// Writes web/public/overview.json: the scoring inputs of every hub airport, for the landing page of the web UI.
// The page scores them in the browser with the core scoring code, so the file holds inputs only: it is stale when the data, the seed list or the scorer's inputs change.
// Run after `npm run data:serve`; test/web/overview.test.ts fails while the file is out of date.

/** The file this script writes and readOverview reads. */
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

/** The overview file as it is on disk now. */
export const readOverview = (): OverviewData => JSON.parse(readFileSync(OVERVIEW_FILE, "utf8")) as OverviewData;

if (isEntryScript(import.meta.url)) {
  const overview = await buildOverview();
  writeFileSync(OVERVIEW_FILE, serialise(overview));
  console.log(`${OVERVIEW_FILE}: ${overview.airports.length} airports`);
}
