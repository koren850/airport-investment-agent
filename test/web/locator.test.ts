import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nodeStore } from "../../src/cli/nodeStore.js";
import { airportTools } from "../../src/core/index.js";
import { locatorOf } from "../../web/src/locator.js";
import { overviewRows, toOverview } from "../../web/src/national.js";
import type { RankedRow } from "../../web/src/types.js";

// The locator map of an answer without a ranking table, built from real tool results and the rows of the overview file.
const data = nodeStore(join(import.meta.dirname, "../../data/serving.sqlite"));
const run = async (name: string, input: unknown) => {
  const tool = airportTools().find((t) => t.name === name)!;
  return { name, result: (await tool.run(tool.schema.parse(input) as never, { data })) as object };
};
const national = async () => {
  const all = (await run("score_airports", { minHub: "N" })).result as { full: { rows: RankedRow[] } };
  return overviewRows(toOverview(all.full.rows));
};

describe("locatorOf", () => {
  it("one airport (unmet demand at SFO): its dot, marked, with the verdict colour of the national ranking", async () => {
    const known = await national();
    const where = locatorOf([await run("get_unmet_demand_proxies", { airport: "SFO" })], known);
    expect(where.rows.map((r) => r.iata)).toEqual(["SFO"]);
    expect(where.focus).toBe("SFO");
    expect(where.rows[0]).toMatchObject({ hub: "L", rule: known.find((r) => r.iata === "SFO")!.rule });
    expect(where.rows[0]!.lat).toBeCloseTo(37.62, 1);
    expect(where.rows[0]!.lon).toBeCloseTo(-122.37, 1);
  });

  it("two airports compared: both, none marked", async () => {
    const where = locatorOf([await run("get_delay_stats", { airports: ["LAX", "SNA"] })], await national());
    expect(where.rows.map((r) => r.iata)).toEqual(["LAX", "SNA"]);
    expect(where.focus).toBeUndefined();
  });

  it("long-haul share: the airport first, then its top destinations that are on the map", async () => {
    const mix = await run("get_route_mix", { airport: "ANC" });
    const where = locatorOf([mix], await national());
    const dests = (mix.result as { full: { topDestinations: { dest: string }[] } }).full.topDestinations.map((d) => d.dest);
    expect(dests.length).toBeGreaterThan(0);
    expect(where.rows[0]!.iata).toBe("ANC");
    expect(where.focus).toBe("ANC");
    expect(where.rows.slice(1).map((r) => r.iata)).toEqual(dests);
  });

  it("without the overview file the coordinates of lookup_airport are enough; the same airport from two tools is one dot", async () => {
    const where = locatorOf([await run("lookup_airport", { query: "SFO" }), await run("get_unmet_demand_proxies", { airport: "SFO" })]);
    expect(where.rows).toHaveLength(1);
    expect(where.rows[0]).toMatchObject({ iata: "SFO", hub: "L", score: null, name: "San Francisco International Airport" });
    expect(where.rows[0]!.lat).toBeCloseTo(37.62, 1);
  });

  it("no coordinates anywhere, or no airport at all: no map", async () => {
    expect(locatorOf([await run("get_unmet_demand_proxies", { airport: "SFO" })]).rows).toEqual([]);
    expect(locatorOf([await run("calculate", { a: 1, op: "add", b: 2 })], await national()).rows).toEqual([]);
    expect(
      locatorOf([{ name: "x", result: { full: { airport: 7, airports: "no", topDestinations: [null, { dest: "ZZZ" }] } } }]).rows,
    ).toEqual([]);
  });
});

describe("locatorOf with a lookup that found several airports", () => {
  it("'Portland', then the delays of PDX: PDX only; the other matches are not drawn", async () => {
    const lookup = await run("lookup_airport", { query: "Portland" });
    const found = (lookup.result as { matches: { iata: string }[] }).matches.map((m) => m.iata);
    expect(found.length).toBeGreaterThan(1);
    expect(found).toContain("PWM");
    for (const known of [await national(), []]) {
      const where = locatorOf([lookup, await run("get_delay_stats", { airports: ["PDX"] })], known);
      expect(where.rows.map((r) => r.iata)).toEqual(["PDX"]);
      expect(where.focus).toBe("PDX");
      expect(where.rows[0]!.lat).toBeCloseTo(45.59, 1); // without the overview rows the lookup still lends its coordinates
    }
  });

  it("'San Francisco', then unmet demand at SFO: SFO only (that tool names no other airport)", async () => {
    const lookup = await run("lookup_airport", { query: "San Francisco" });
    const where = locatorOf([lookup, await run("get_unmet_demand_proxies", { airport: "SFO" })], await national());
    expect(where.rows.map((r) => r.iata)).toEqual(["SFO"]);
    expect(where.focus).toBe("SFO");
  });

  it("a lookup alone: the answer is about what it found, so every match is drawn", async () => {
    const lookup = await run("lookup_airport", { query: "Portland" });
    const found = (lookup.result as { matches: { iata: string }[] }).matches.map((m) => m.iata);
    const where = locatorOf([lookup]);
    expect(where.rows.map((r) => r.iata)).toEqual(found);
    expect(where.focus).toBeUndefined();
  });
});
