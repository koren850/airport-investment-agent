import { describe, expect, it } from "vitest";
import { buildOverview, readOverview, serialise } from "../../scripts/build-overview.js";
import { nodeStore } from "../../src/cli/nodeStore.js";
import { airportTools } from "../../src/core/tools/airportTools.js";
import { WEIGHTS } from "../../src/core/scoring/config.js";
import {
  addToQuestion,
  askAbout,
  compareQuestion,
  fillQuestion,
  forgetNational,
  loadOverview,
  nationalData,
  nationalNow,
  overviewRows,
  placeInTable,
  topPerClass,
} from "../../web/src/national.js";
import { rerank } from "../../web/src/rerank.js";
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
  const regional = async (input: object) =>
    (await tool.run(tool.schema.parse(input) as never, { data })) as { full: { rows: RankedRow[] } };
  const places = (rows: RankedRow[]) => rows.map((r) => [r.iata, r.classRank, r.classSize]);
  it("the landing rows carry the tool's national place: BGR is 2 of 254 non-hubs", async () => {
    const rows = overviewRows(readOverview());
    expect(rows.find((r) => r.iata === "BGR")).toMatchObject({ classRank: 2, classSize: 254 });
    expect(places(rows)).toEqual(places(await national()));
  });
  it("re-ranked with other weights and the national metrics, a regional table gets the place the server gives for those weights", async () => {
    const weights = { growth: 1, pressure: 0, scale: 0, mix: 0, size: 0 };
    const { full } = await regional({ region: "new-england" });
    const server = await regional({ region: "new-england", weights });
    const all = readOverview().airports.map((a) => a.metrics);
    const mine = rerank(full.rows, weights, "score", WEIGHTS, all);
    expect(places(mine)).toEqual(places(server.full.rows));
    expect(places(mine)).not.toEqual(places(full.rows));
  });
  it("without the national metrics the place is left out, never counted inside the region", async () => {
    const { full } = await regional({ region: "new-england" });
    for (const r of rerank(full.rows, { ...WEIGHTS, growth: 0.5 })) expect([r.classRank, r.classSize]).toEqual([undefined, undefined]);
  });
});

describe("the national file, loaded once for the page", () => {
  const file = { airports: [] };
  const loader = (fails: number) => {
    let calls = 0;
    const load = async () => {
      if (++calls <= fails) throw new Error("down");
      return file;
    };
    return { load, calls: () => calls };
  };
  it("is fetched once, and is then at hand without waiting", async () => {
    forgetNational();
    const l = loader(0);
    expect(nationalNow()).toBeUndefined();
    await nationalData(l.load);
    await nationalData(l.load);
    expect([l.calls(), nationalNow()]).toEqual([1, file]);
  });
  it("a failed load is tried once more", async () => {
    forgetNational();
    const l = loader(1);
    expect(await nationalData(l.load)).toBe(file);
    expect(l.calls()).toBe(2);
  });
  it("two failures are reported, nothing is kept, and the next call starts again", async () => {
    forgetNational();
    const l = loader(2);
    await expect(nationalData(l.load)).rejects.toThrow("down");
    expect(nationalNow()).toBeUndefined();
    expect(await nationalData(l.load)).toBe(file);
    forgetNational();
  });
  it("without it a table counts inside itself, each class from 1", () => {
    const ranks = placeInTable([row("AAA", "L"), row("BBB", "M"), row("CCC", "L"), row("EEE", "M"), row("FFF", "L")]);
    expect([...ranks.values()]).toEqual([1, 1, 2, 2, 3]);
  });
});

describe("sort by growth since 2019", () => {
  it("keeps that order when re-ranked: fastest growing first, missing growth last, ties in score order", async () => {
    const rows = (await national()).filter((r) => r.hub === "S" || r.hub === "N");
    const sorted = rerank(rows, { ...WEIGHTS, growth: 0.5 }, "growth2019");
    const growth = sorted.map((r) => r.metrics?.cagr19);
    const known = growth.filter((g) => g !== undefined);
    expect(known.length).toBeGreaterThan(10);
    expect(growth.slice(0, known.length)).toEqual([...known].sort((a, b) => b - a)); // every known value first, in falling order
    expect(growth.slice(known.length).every((g) => g === undefined)).toBe(true);
    const tail = sorted.slice(known.length).map((r) => r.iata);
    const byScore = rerank(rows, { ...WEIGHTS, growth: 0.5 }).map((r) => r.iata);
    expect(tail).toEqual(byScore.filter((i) => tail.includes(i)));
    expect(sorted.map((r) => r.iata)).not.toEqual(byScore);
  });
});

describe("top candidates per hub class", () => {
  it("takes the first n terminal candidates of each class, large hubs first, and counts the scored airports of the class", () => {
    const rows = [
      row("N1", "N"),
      row("L1", "L"),
      row("L2", "L", 60, "airside"),
      row("L3", "L"),
      row("L4", "L"),
      row("L5", "L", null),
      row("S1", "S", null),
    ];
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

describe("the airport card's question helpers", () => {
  it("adds the code at the end of a typed question, once", () => {
    expect(addToQuestion("", "BOS")).toBe("BOS");
    expect(addToQuestion("Compare PWM and  ", "BOS")).toBe("Compare PWM and BOS");
    expect(addToQuestion("Is BOS busy?", "BOS")).toBe("Is BOS busy?");
    expect(addToQuestion("Is BOSTON busy?", "BOS")).toBe("Is BOSTON busy? BOS");
    expect(addToQuestion("is bos busy", "BOS")).toBe("is bos busy");
    expect(addToQuestion("near 21G4", "1G4")).toBe("near 21G4 1G4");
  });
  it("writes the question in the page's language", () => {
    expect(askAbout({ iata: "BOS" }, "he")).toBe("ספרו לי על BOS");
    // no English name in Hebrew: it would tip the question to English
    expect(askAbout({ iata: "ATL", name: "Hartsfield - Jackson Atlanta International" }, "he")).toBe("ספרו לי על ATL");
    expect(compareQuestion("BOS", "PWM")).toBe("Compare BOS and PWM as candidates for terminal expansion");
    expect(compareQuestion("BOS", "PWM", "he")).toContain("BOS ל-PWM");
  });
});
