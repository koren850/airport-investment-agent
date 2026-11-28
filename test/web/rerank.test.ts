import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nodeStore } from "../../src/cli/nodeStore.js";
import { AuditLog } from "../../src/core/index.js";
import { WEIGHTS } from "../../src/core/scoring/config.js";
import { airportTools } from "../../src/core/tools/airportTools.js";
import { cliLine, rerank, scoreRow } from "../../web/src/rerank.js";
import type { Row } from "../../web/src/types.js";

// The page re-ranks with the core scoring over the rows of the tool result. These tests run it on the real data.
const data = nodeStore(join(import.meta.dirname, "../../data/serving.sqlite"));
const tool = airportTools().find((t) => t.name === "score_airports")!;
const run = async (input: unknown) => ((await tool.run(tool.schema.parse(input) as never, { data, audit: new AuditLog() })) as { full: { rows: Row[]; weights: typeof WEIGHTS }; rows: object[] });

describe("browser re-rank", () => {
  it("with the server weights it gives the server ranking, scores and verdicts", async () => {
    const { full } = await run({});
    const again = rerank(full.rows, full.weights);
    expect(again.map((r) => [r.iata, r.score, r.range, r.verdict])).toEqual(full.rows.map((r) => [r.iata, r.score, r.range, r.verdict]));
  });

  it("with the default weights it gives the ranking of the server asked for those weights", async () => {
    const { full } = await run({ region: "new-england" });
    const typed = await run({ region: "new-england", weights: { growth: 0.3, pressure: 0.3, scale: 0.15, mix: 0.15, size: 0.1 } });
    expect(rerank(full.rows, WEIGHTS).map((r) => r.iata)).toEqual(typed.full.rows.map((r) => r.iata));
  });

  it("changed weights re-rank, and match the server asked with those weights", async () => {
    const { full } = await run({});
    const weights = { growth: 1, pressure: 0, scale: 0, mix: 0, size: 0 };
    const mine = rerank(full.rows, weights);
    const server = await run({ weights });
    expect(mine.map((r) => r.iata)).not.toEqual(full.rows.map((r) => r.iata));
    expect(mine.map((r) => [r.iata, r.score])).toEqual(server.full.rows.map((r) => [r.iata, r.score]));
  });

  it("the breakdown matches the server row, and the model copy carries no metrics", async () => {
    const { full, rows } = await run({ region: "new-england" });
    expect(rows.every((r) => !("metrics" in r))).toBe(true);
    for (const row of full.rows) {
      const r = scoreRow(row, full.weights)!;
      expect(r.base).toBeCloseTo(row.base!, 9);
      expect(r.score).toBe(row.score);
    }
  });

  it("all-zero sliders fall back to the default weights instead of NaN", async () => {
    const { full } = await run({ region: "new-england" });
    const zero = rerank(full.rows, { growth: 0, pressure: 0, scale: 0, mix: 0, size: 0 });
    expect(zero.every((r) => r.score === null || Number.isFinite(r.score))).toBe(true);
  });

  it("the CLI line carries the weights", () => {
    expect(cliLine({ growth: 0.4, pressure: 0.2, scale: 0.15, mix: 0.15, size: 0.1 })).toContain("growth=0.4,pressure=0.2,scale=0.15,mix=0.15,size=0.1");
  });
});
