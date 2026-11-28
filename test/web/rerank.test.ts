import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nodeStore } from "../../src/cli/nodeStore.js";
import { WEIGHTS } from "../../src/core/scoring/config.js";
import { airportTools } from "../../src/core/tools/airportTools.js";
import { parseWeights } from "../../src/cli/commands/score.js";
import { scoreAirport } from "../../src/core/scoring/score.js";
import { cliLine, rerank, scoreRow } from "../../web/src/rerank.js";
import type { RankedRow } from "../../web/src/types.js";

// The page re-ranks with the core scoring over the rows of the tool result. These tests run it on the real data.
const data = nodeStore(join(import.meta.dirname, "../../data/serving.sqlite"));
const tool = airportTools().find((t) => t.name === "score_airports")!;
const run = async (input: unknown) =>
  (await tool.run(tool.schema.parse(input) as never, { data })) as { full: { rows: RankedRow[]; weights: typeof WEIGHTS }; rows: object[] };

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

  it("the verdict rule follows a weight change, as the server computes it", async () => {
    const { full } = await run({});
    const weights = { growth: 0, pressure: 0, scale: 1, mix: 0, size: 0 };
    const mine = rerank(full.rows, weights);
    const server = new Map((await run({ weights })).full.rows.map((r) => [r.iata, r.rule]));
    expect(mine.map((r) => [r.iata, r.rule])).toEqual(mine.map((r) => [r.iata, server.get(r.iata)]));
    const before = new Map(full.rows.map((r) => [r.iata, r.rule]));
    expect(mine.some((r) => r.rule !== before.get(r.iata))).toBe(true);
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

  it("all-zero or size-only sliders fall back to the given weights, never NaN", async () => {
    const { full } = await run({ region: "new-england" });
    for (const weights of [
      { growth: 0, pressure: 0, scale: 0, mix: 0, size: 0 },
      { growth: 0, pressure: 0, scale: 0, mix: 0, size: 1 },
    ]) {
      const out = rerank(full.rows, weights, "score", full.weights);
      expect(out.map((r) => [r.iata, r.score])).toEqual(full.rows.map((r) => [r.iata, r.score]));
      expect(out.every((r) => Number.isFinite(r.confidence))).toBe(true);
    }
  });

  it("the core never returns a NaN confidence, even with part weights of 0", async () => {
    const { full } = await run({ region: "new-england" });
    const r = scoreAirport(full.rows[0]!.metrics!, { weights: { growth: 0, pressure: 0, scale: 0, mix: 0, size: 1 } });
    expect(Number.isFinite(r.confidence)).toBe(true);
    expect(r.rule).toBeTypeOf("string");
  });

  it("the CLI line carries the raw slider values and the question's scope", () => {
    const line = cliLine(
      { growth: 0.4, pressure: 0.2, scale: 0.15, mix: 0.15, size: 0.1 },
      { filter: { region: "new-england" }, minHub: "N", sortBy: "enplanements" },
    );
    expect(line).toBe(
      "npm run airport -- score --region new-england --min-hub N --sort enplanements --weights growth=0.4,pressure=0.2,scale=0.15,mix=0.15,size=0.1",
    );
  });

  it("the CLI weights parser accepts pairs and refuses duplicates and unknown names", () => {
    expect(parseWeights("growth=0.4,mix=0.1")).toEqual({ growth: 0.4, mix: 0.1 });
    expect(() => parseWeights("growth=0.4,growth=0.2")).toThrow(/twice/);
    expect(() => parseWeights("speed=1")).toThrow(/not a weight/);
    expect(() => parseWeights("growth=abc")).toThrow(/number/);
  });
});
