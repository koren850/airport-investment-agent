import { describe, expect, it } from "vitest";
import { buildOverview, readOverview, serialise } from "../../scripts/build-overview.js";
import { nodeStore } from "../../src/cli/nodeStore.js";
import { airportTools } from "../../src/core/tools/airportTools.js";
import { askAbout, classRanks, fillQuestion, loadOverview, overviewRows, topPerClass } from "../../web/src/national.js";
import type { RankedRow } from "../../web/src/types.js";
import { join } from "node:path";

// The landing page scores every hub airport in the browser from web/public/overview.json. These tests run on the real data.
const data = nodeStore(join(import.meta.dirname, "../../data/serving.sqlite"));
const tool = airportTools().find((t) => t.name === "score_airports")!;
const national = async () =>
  ((await tool.run(tool.schema.parse({ minHub: "N" }) as never, { data })) as { full: { rows: RankedRow[] } }).full.rows;
const row = (iata: string, hub: string, score: number | null = 50, type: RankedRow["type"] = "terminal") =>
  ({ iata, hub, score, type, range: null, confidence: 1, verdict: "", flags: [] }) as RankedRow;

describe("overview file", () => {
  // The file goes stale when the data, the seed list or the scorer's inputs change: then run `npm run data:overview`.
  it("matches a fresh build from data/serving.sqlite and the seed list (if this fails: npm run data:overview)", async () => {
    expect(serialise(readOverview())).toBe(serialise(await buildOverview(data)));
  });
  it("scored in the browser it is the tool's nationwide ranking: same order, scores, verdicts and added boardings", async () => {
    const pick = (r: RankedRow) => [
      r.iata,
      r.hub,
      r.score,
      r.range,
      r.confidence,
      r.verdict,
      r.rule,
      r.type,
      r.flags,
      r.addedBoardingsTo2035,
    ];
    expect(overviewRows(readOverview()).map(pick)).toEqual((await national()).map(pick));
  });
  it("holds the scorer's inputs only, no scores: it is stale when the data, the seed list or the scorer's inputs change", () => {
    const first = readOverview().airports[0]!;
    expect(Object.keys(first).sort()).toEqual(["hub", "iata", "lat", "lon", "metrics", "name"]);
  });
});

describe("rank within the hub class", () => {
  it("counts each class from 1, in the order given", () => {
    const ranks = classRanks([row("AAA", "L"), row("BBB", "M"), row("CCC", "L"), row("DDD", "N"), row("EEE", "M"), row("FFF", "L")]);
    expect([...ranks]).toEqual([
      ["AAA", 1],
      ["BBB", 1],
      ["CCC", 2],
      ["DDD", 1],
      ["EEE", 2],
      ["FFF", 3],
    ]);
  });
  it("on the real ranking the first airport of every class is 1, and ranks follow the score", async () => {
    const rows = await national();
    const ranks = classRanks(rows);
    for (const hub of ["L", "M", "S", "N"]) {
      const inClass = rows.filter((r) => r.hub === hub);
      expect(inClass.map((r) => ranks.get(r.iata))).toEqual(inClass.map((_, i) => i + 1));
    }
  });
});

describe("top candidates per hub class", () => {
  it("takes the first n terminal candidates of each class, large hubs first, and counts the whole class", () => {
    const rows = [row("N1", "N"), row("L1", "L"), row("L2", "L", 60, "airside"), row("L3", "L"), row("L4", "L"), row("S1", "S", null)];
    expect(topPerClass(rows, 2).map((c) => [c.hub, c.total, c.rows.map((r) => r.iata)])).toEqual([
      ["L", 4, ["L1", "L3"]],
      ["N", 1, ["N1"]],
    ]);
  });
  it("on the real data gives 5 scored airports for each of the four classes", () => {
    const tops = topPerClass(overviewRows(readOverview()), 5);
    expect(tops.map((c) => c.hub)).toEqual(["L", "M", "S", "N"]);
    for (const c of tops) {
      expect(c.rows).toHaveLength(5);
      expect(c.rows.every((r) => r.hub === c.hub && r.score !== null)).toBe(true);
    }
  });
});

describe("asking about an airport", () => {
  it("names the code and, when known, the airport", () => {
    expect(askAbout({ iata: "SFO", name: "San Francisco International Airport" })).toBe(
      "Tell me about SFO (San Francisco International Airport)",
    );
    expect(askAbout({ iata: "SFO" })).toBe("Tell me about SFO");
  });
});

describe("a click on an airport fills the question box", () => {
  const sfo = "Tell me about SFO",
    den = "Tell me about DEN";
  it("when the box is empty or holds only spaces", () => {
    expect(fillQuestion("", undefined, sfo)).toBe(sfo);
    expect(fillQuestion("  \n", undefined, sfo)).toBe(sfo);
  });
  it("over the question an earlier click wrote", () => expect(fillQuestion(sfo, sfo, den)).toBe(den));
  it("never over text the reader typed, or an earlier click's question the reader edited", () => {
    expect(fillQuestion("Compare LA and Santa Ana", undefined, sfo)).toBe("Compare LA and Santa Ana");
    expect(fillQuestion(`${sfo} and its delays`, sfo, den)).toBe(`${sfo} and its delays`);
  });
});

describe("loading the overview", () => {
  const answer = (body: string, type: string, status = 200) =>
    (async () => new Response(body, { status, headers: { "content-type": type } })) as unknown as typeof fetch;
  it("reads the file", async () => {
    const data = { airports: [{ iata: "SFO", hub: "L", metrics: { iata: "SFO", hub: "L", pct: {} } }] };
    expect(await loadOverview(answer(JSON.stringify(data), "application/json"))).toEqual(data);
  });
  it("refuses the SPA fallback page, an error status and a file of another shape", async () => {
    await expect(loadOverview(answer("<!doctype html>", "text/html"))).rejects.toThrow(/could not be loaded/);
    await expect(loadOverview(answer("{}", "application/json", 500))).rejects.toThrow(/could not be loaded/);
    await expect(loadOverview(answer('{"airports":[{}]}', "application/json"))).rejects.toThrow(/could not be loaded/);
    await expect(loadOverview(answer("not json", "application/json"))).rejects.toThrow(/could not be loaded/);
  });
});
