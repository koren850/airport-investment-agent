import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { aliasOf, lookupAirport, metroOf } from "../../src/core/tools/lookupAirport.js";
import { stateCode, statesOf } from "../../src/core/data/regions.js";
import { nodeStore } from "../../src/cli/nodeStore.js";

const FILE = join(import.meta.dirname, "../../data/serving.sqlite");

// Reads the serving DB. A fresh clone without it skips these .
describe.skipIf(!existsSync(FILE))("lookup_airport", () => {
  const ctx = { data: nodeStore(FILE) };
  const lookup = (query: string) =>
    lookupAirport.run({ query }, ctx) as Promise<{ matches: { iata: string; name: string }[]; assumed?: string }>;
  const codes = (r: { matches: { iata: string }[] }) => r.matches.map((m) => m.iata);

  it("finds SFO by code", async () => {
    expect((await lookup("SFO")).matches[0]?.name).toMatch(/San Francisco/);
  });

  it('"London" matches GON and LOZ, both in the US', async () => {
    expect(codes(await lookup("London"))).toEqual(expect.arrayContaining(["GON", "LOZ"]));
  });

  it('"Santa Ana" resolves to SNA', async () => {
    expect((await lookup("Santa Ana")).matches[0]?.iata).toBe("SNA");
  });

  it('"LA" is taken as LAX and says so', async () => {
    const r = await lookup("LA");
    expect(r.matches[0]?.iata).toBe("LAX");
    expect(r.assumed).toBe("LA taken as LAX");
  });

  it("any other two-letter query is an error, never a LIKE", async () => {
    await expect(lookup("ZZ")).rejects.toThrow(/two-letter/);
  });

  it("a query of only % or _ finds nothing", async () => {
    for (const q of ["%", "%%", "_", "_%_"]) await expect(lookup(q), q).rejects.toThrow(/no US commercial airport/);
  });

  it('"city state" finds the city in that state: Portland Maine is PWM, Portland OR is PDX', async () => {
    expect(codes(await lookup("Portland Maine"))).toEqual(["PWM"]);
    expect(codes(await lookup("Portland, ME"))).toEqual(["PWM"]);
    expect(codes(await lookup("Portland OR"))[0]).toBe("PDX");
    expect(codes(await lookup("Seattle"))[0]).toBe("SEA");
  });

  it("four metro areas return all their airports and say so", async () => {
    const bay = await lookup("the Bay Area");
    expect(codes(bay).sort()).toEqual(["OAK", "SFO", "SJC"]);
    expect(bay.assumed).toBe("the Bay Area taken as its commercial airports SFO, OAK, SJC");
    expect(codes(await lookup("New York")).sort()).toEqual(["EWR", "JFK", "LGA"]);
    expect(codes(await lookup("Washington, D.C.")).sort()).toEqual(["BWI", "DCA", "IAD"]);
    expect(codes(await lookup("Chicago")).sort()).toEqual(["MDW", "ORD"]);
  });

  it("% and _ inside a query are plain characters", async () => {
    await expect(lookup("San%Francisco")).rejects.toThrow(/no US commercial airport/);
  });
});

describe("alias and region lookups ignore prototype keys", () => {
  it("only own keys count", async () => {
    for (const k of ["constructor", "__proto__", "toString", "hasOwnProperty"]) {
      expect(aliasOf(k)).toBeUndefined();
      expect(statesOf(k)).toBeUndefined();
      expect(stateCode(k)).toBeUndefined();
      expect(metroOf(k)).toBeUndefined();
    }
    expect(stateCode("New Hampshire")).toBe("NH");
    for (const k of ["Washington", "Bay", "bay", "the area"]) expect(metroOf(k), k).toBeUndefined(); // a state or a word, not a metro
    expect(metroOf("Chicago metro area")).toEqual(["ORD", "MDW"]);
    expect(metroOf("Chicago area")).toEqual(["ORD", "MDW"]);
    expect(metroOf("the New York area")).toEqual(["JFK", "LGA", "EWR"]);
    expect(metroOf("Washington DC area")).toEqual(["DCA", "IAD", "BWI"]);
    expect(metroOf("the Washington area")).toBeUndefined(); // the state or the city: not guessed
    expect(metroOf("the Bay Area")).toEqual(["SFO", "OAK", "SJC"]);
    expect(aliasOf("LA")).toBe("LAX");
    expect(statesOf("New England")).toContain("MA");
  });

  it("gives total passengers as an estimate of twice the boardings, so a 'passengers' figure can be checked", async () => {
    const out = (await lookupAirport.run({ query: "BOS" }, { data: nodeStore(FILE) })) as {
      matches: { enpl_2025: number; est_total_passengers_2025: number }[];
      assumptions: string[];
    };
    expect(out.matches[0]).toMatchObject({ enpl_2025: 21_021_153, est_total_passengers_2025: 42_000_000 }); // rounded: not an exact count
    expect(out.assumptions.join(" ")).toContain("about twice the boardings");
  });
});
