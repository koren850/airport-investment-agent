import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SEED_CONTEXT, seedCoverage } from "../../src/core/data/context.js";
import { checkAnswer, collectNumbers, dataOnly } from "../../src/core/agent/numberGuard.js";
import { loadMetrics } from "../../src/core/data/metrics.js";
import { lookupAirport } from "../../src/core/tools/lookupAirport.js";
import {
  airportTools,
  flagLabels,
  getDelayStats,
  getRouteMix,
  getUnmetDemandProxies,
  scoreAirports,
} from "../../src/core/tools/airportTools.js";
import { FLAGS } from "../../src/core/scoring/config.js";
import { rankAirports } from "../../src/core/scoring/score.js";
import type { DataStore } from "../../src/core/data/store.js";
import { nodeStore } from "../../src/cli/nodeStore.js";
import { NATIONAL_BUSIEST_CY2025 } from "../golden.js";

const FILE = join(import.meta.dirname, "../../data/serving.sqlite");

describe.skipIf(!existsSync(FILE))("the four data tools on serving.sqlite", () => {
  const data = nodeStore(FILE);
  const ctx = { data };
  type Out = {
    assumptions: string[];
    sources: unknown[];
    full: { rows?: { iata: string; boardings2025: number; score: number }[] };
    rows?: unknown[];
  };
  const run = async (tool: { schema: { parse(x: unknown): unknown }; run(i: never, c: typeof ctx): Promise<unknown> }, input: unknown) =>
    (await tool.run(tool.schema.parse(input) as never, ctx)) as Out;

  it("the registry holds lookup_airport, the four data tools and calculate", () => {
    expect(airportTools().map((t) => t.name)).toEqual([
      "lookup_airport",
      "score_airports",
      "get_delay_stats",
      "get_route_mix",
      "get_unmet_demand_proxies",
      "calculate",
    ]);
  });

  it("every tool returns at least 2 assumptions and its sources", async () => {
    const outs = [
      await run(scoreAirports, { region: "new-england" }),
      await run(getDelayStats, { airports: ["LAX", "SNA"] }),
      await run(getRouteMix, { airport: "ANC" }),
      await run(getUnmetDemandProxies, { airport: "SFO" }),
    ];
    for (const o of outs) {
      expect(o.assumptions.length).toBeGreaterThanOrEqual(2);
      expect(o.sources.length).toBeGreaterThan(0);
    }
  });

  type Row = { iata: string; hub: string; type: string };
  it("a regional filter sends every row (up to 30) to the model, grouped by hub class", async () => {
    const o = await run(scoreAirports, { region: "new-england" });
    expect(o.rows).toHaveLength(16);
    expect(o.full.rows).toHaveLength(16);
    const classes = (o.rows as Row[]).map((r) => "LMSN".indexOf(r.hub));
    expect(classes).toEqual([...classes].sort((a, b) => a - b));
    expect((await run(scoreAirports, { state: "TX", minHub: "N" })).rows!.length).toBeLessThanOrEqual(30);
  });

  it("the model copy says how many rows it shows", async () => {
    const o = (await run(scoreAirports, {})) as unknown as { rows: unknown[]; rowsShown: number; rowsTotal: number };
    expect(o.rowsShown).toBe(o.rows.length);
    expect(o.rowsTotal).toBeGreaterThan(o.rowsShown);
  });

  it("scope says how many airports are shown, out of how many, under which filter", async () => {
    const scope = async (input: object) => ((await run(scoreAirports, input)) as unknown as { scope: string }).scope;
    expect(await scope({})).toMatch(
      /^Showing \d+ of \d+ airports: the whole nation, large and medium and small hubs only \(the default: non-hub airports are left out\)\.$/,
    );
    const medium = (await run(scoreAirports, { minHub: "M" })) as unknown as { scope: string; rowsShown: number; rowsTotal: number };
    expect(medium.scope).toBe(`Showing ${medium.rowsShown} of ${medium.rowsTotal} airports: the whole nation, large and medium hubs only.`);
    expect(medium.rowsShown).toBeLessThan(medium.rowsTotal); // a subset: the answer must not call it "all"
    expect(await scope({ region: "new-england" })).toBe("Showing 16 of 16 airports: the new england region, every hub class.");
  });

  it("a nationwide list of 30 or fewer is shown whole: 'all large hubs' can be filtered by the model", async () => {
    const large = (await run(scoreAirports, { minHub: "L" })) as unknown as { scope: string; rowsShown: number; rowsTotal: number };
    expect(large.scope).toBe("Showing 30 of 30 airports: the whole nation, large hubs only.");
  });

  it("the model's rows carry past growth, load factor and departure delays, and flags in plain words", async () => {
    const o = (await run(scoreAirports, { airports: ["SFO", "JFK"] })) as unknown as {
      rows: { iata: string; flags: string[]; growthSince2019PctPerYear: number; loadFactorPct: number; departuresDelayedPct: number }[];
      full: { rows: { iata: string; flags: string[] }[] };
    };
    const sfo = o.rows.find((r) => r.iata === "SFO")!;
    expect(sfo).toMatchObject({ growthSince2019PctPerYear: -0.9, loadFactorPct: 82.3, departuresDelayedPct: 26.21 });
    const jfk = o.rows.find((r) => r.iata === "JFK")!;
    expect(jfk.flags).toContain("flights are slot controlled");
    for (const id of Object.keys(FLAGS)) expect(flagLabels([id])[0], id).toMatch(/^[^\d_]+$/); // every flag has a label, with no digit and no id
    expect(JSON.stringify(o.rows)).not.toMatch(/slot_controlled|airside_delay/); // ids stay out of the model's copy
    expect(o.full.rows.find((r) => r.iata === "JFK")!.flags).toContain("slot_controlled"); // the page still gets the ids
  });

  it("sortBy growth2019 lists the fastest growing since 2019 first, in that order", async () => {
    const o = (await run(scoreAirports, { region: "midwest", sortBy: "growth2019" })) as unknown as {
      rows: { iata: string; growthSince2019PctPerYear: number }[];
    };
    const growth = o.rows.map((r) => r.growthSince2019PctPerYear);
    expect(growth).toEqual([...growth].sort((a, b) => b - a));
    expect(o.rows[0]!.iata).toBe("ATW");
  });

  it("an airport under 50,000 boardings has no growth rate, so it never leads a growth ranking (SLN in the Midwest, RIW nationally)", async () => {
    type Row = {
      iata: string;
      boardings2025: number;
      growthSince2019PctPerYear?: number;
      flags: string[];
      metrics: { cagr19?: number; cagr2y?: number };
    };
    const o = (await run(scoreAirports, { minHub: "N", sortBy: "growth2019" })) as unknown as { rows: Row[]; full: { rows: Row[] } };
    const small = o.full.rows.filter((r) => r.boardings2025 < 50_000);
    expect(small.length).toBeGreaterThan(100);
    expect(small.filter((r) => r.metrics.cagr19 !== undefined || r.metrics.cagr2y !== undefined)).toEqual([]);
    expect(small.every((r) => r.flags.includes("small_base"))).toBe(true);
    expect(o.rows.every((r) => r.boardings2025 >= 50_000 && r.growthSince2019PctPerYear !== undefined)).toBe(true);
    for (const code of ["SLN", "RIW", "LNS", "JST"]) expect(o.rows.map((r) => r.iata)).not.toContain(code);
  });

  it("informal regions and metro areas say which states or airports they stand for", async () => {
    const notes = async (region: string) =>
      ((await run(scoreAirports, { region })) as unknown as { assumptions: string[] }).assumptions.join("\n");
    expect(await notes("Southeast")).toContain("Region southeast = the states AL, FL, GA, KY, MS, NC, SC, TN, VA, WV (a common reading");
    expect(await notes("West Coast")).toContain("Region west-coast = the states CA, OR, WA");
    expect(await notes("pacific northwest")).toContain("the states ID, OR, WA");
    expect(await notes("the Midwest")).toMatch(/Region midwest = the states IL, IN, MI, OH, WI, IA, KS, MN, MO, NE, ND, SD\.$/m);
    const bay = (await run(scoreAirports, { region: "Bay Area" })) as unknown as { rows: { iata: string }[]; assumptions: string[] };
    expect(bay.rows.map((r) => r.iata).sort()).toEqual(["OAK", "SFO", "SJC"]);
    expect(bay.assumptions.join("\n")).toContain("Bay Area taken as its commercial airports SFO, OAK, SJC.");
  });

  it("a weight asked for is kept as given and the others fill the rest; weightsPct has all five applied shares", async () => {
    const w = async (weights: object) =>
      ((await run(scoreAirports, { region: "new-england", weights })) as unknown as { weightsPct: Record<string, number> }).weightsPct;
    const defaults = { growth: 30, pressure: 30, scale: 15, mix: 15, size: 10 };
    expect(await w({ growth: 0.5 })).toEqual({ growth: 50, pressure: 21, scale: 11, mix: 11, size: 7 });
    expect(await w({ growth: 0.5, size: 0 })).toEqual({ growth: 50, pressure: 25, scale: 13, mix: 13, size: 0 });
    // 1 or more asked for: the asked shares are scaled to sum 1 and the others get 0
    expect(await w({ growth: 0.5, pressure: 0.51 })).toEqual({ growth: 50, pressure: 50, scale: 0, mix: 0, size: 0 });
    expect(await w({ growth: 0.05, pressure: 0.55, scale: 0.3, mix: 0.1 })).toEqual({
      growth: 5,
      pressure: 55,
      scale: 30,
      mix: 10,
      size: 0,
    }); // sums to 1.0000000000000002
    // {} is no weights: the defaults, and no "weights changed" line
    const empty = (await run(scoreAirports, { region: "new-england", weights: {} })) as unknown as {
      weightsPct: object;
      assumptions: string[];
    };
    expect(empty.weightsPct).toEqual(defaults);
    expect(empty.assumptions.join(" ")).not.toMatch(/Weights changed/);
  });

  it("growth since 2019 comes back as a percent too, so the answer need not convert the ratio itself (eval cmp-F2)", async () => {
    const { full: _full, ...forModel } = (await run(getUnmetDemandProxies, { airport: "BOS" })) as unknown as {
      peerGap: Record<string, number>;
      full: unknown;
    };
    expect(forModel.peerGap).toMatchObject({ ratio: 1.016, growthPct: 1.6, classMedianRatio: 1.04, classMedianGrowthPct: 4 });
    expect(checkAnswer("BOS grew 1.6% since 2019.", collectNumbers(dataOnly(forModel))).unverified).toEqual([]);
  });

  it("the applied share is quotable: it is a tool result, whatever the model sent", async () => {
    const { full: _full, ...forModel } = (await run(scoreAirports, { region: "new-england", weights: { growth: 0.42 } })) as Record<
      string,
      unknown
    >;
    expect(checkAnswer("Growth carries 42% of the score.", collectNumbers(dataOnly(forModel))).unverified).toEqual([]);
  });

  it("nationwide: top 5 per hub class plus every row that is not a terminal opportunity", async () => {
    const o = await run(scoreAirports, {});
    const rows = o.rows as Row[];
    const all = o.full.rows as unknown as Row[];
    for (const hub of "LMS") expect(rows.filter((r) => r.hub === hub && r.type === "terminal").length).toBeLessThanOrEqual(5);
    expect(rows.length).toBeLessThan(all.length);
    expect(rows.filter((r) => r.type !== "terminal")).toHaveLength(all.filter((r) => r.type !== "terminal").length);
  });

  it("nationwide sorted by boardings: the first rows in that order, so the busiest airport is the top row", async () => {
    const o = await run(scoreAirports, { sortBy: "enplanements" });
    const rows = o.rows as { iata: string; boardings2025: number }[];
    expect(rows[0]!.iata).toBe(NATIONAL_BUSIEST_CY2025.locid);
    expect(rows.map((r) => r.boardings2025)).toEqual([...rows.map((r) => r.boardings2025)].sort((a, b) => b - a));
  });

  it("rejected airports do not use up the 5 places of their class", async () => {
    const o = await run(scoreAirports, {});
    const terminal = (o.rows as Row[]).filter((r) => r.type === "terminal");
    for (const hub of "LMS") expect(terminal.filter((r) => r.hub === hub)).toHaveLength(5);
  });

  it("delay stats: the window is a readable label", async () => {
    const o = (await run(getDelayStats, { airports: ["SFO"] })) as unknown as { airports: { window: string }[] };
    expect(o.airports[0]!.window).toBe("Oct 2025 - Sep 2026");
  });

  it("every tool refuses an argument it does not know, with a message the model can act on", () => {
    const valid: Record<string, unknown> = {
      lookup_airport: { query: "SFO" },
      score_airports: {},
      get_delay_stats: { airports: ["SFO"] },
      get_route_mix: { airport: "SFO" },
      get_unmet_demand_proxies: { airport: "SFO" },
    };
    for (const t of airportTools()) {
      const r = t.schema.safeParse({ ...(valid[t.name] as object), bogus: 1 });
      expect(r.success, t.name).toBe(false);
      expect(JSON.stringify(r.error?.issues), t.name).toContain("bogus");
    }
  });

  it("weights: at least one of growth, pressure, scale, mix must stay above 0", () => {
    const ok = (weights: object) => scoreAirports.schema.safeParse({ weights }).success;
    expect(ok({ growth: 0, pressure: 0, scale: 0, mix: 0 })).toBe(false);
    expect(ok({ growth: 0, pressure: 0, scale: 0, mix: 0, size: 1 })).toBe(false);
    expect(ok({ growth: 0, pressure: 0, scale: 0, mix: 0, size: 0 })).toBe(false); // all five zero is no weights at all
    expect(ok({})).toBe(true);
    expect(ok({ growth: 0 })).toBe(true);
    expect(ok({ growth: 0, pressure: 0, scale: 0, mix: 0.1 })).toBe(true);
  });

  it("lookup_airport returns the base assumptions and sources", async () => {
    const o = (await lookupAirport.run({ query: "SFO" }, ctx)) as { assumptions: string[]; sources: unknown[] };
    expect(o.assumptions.length).toBeGreaterThanOrEqual(2);
    expect(o.sources.length).toBeGreaterThan(0);
  });

  it("static tables are read once, even over several tool calls and several requests", async () => {
    const queries: string[] = [];
    const counting = {
      version: "count-test",
      all: (sql: string, p?: unknown[]) => (queries.push(sql), data.all(sql, p)),
    } as unknown as DataStore;
    const c = { data: counting };
    for (let i = 0; i < 2; i++) {
      await scoreAirports.run(scoreAirports.schema.parse({ airports: ["SFO"] }), c);
      await getDelayStats.run(getDelayStats.schema.parse({ airports: ["SFO"] }), c);
      await getUnmetDemandProxies.run(getUnmetDemandProxies.schema.parse({ airport: "SFO" }), c);
    }
    expect(queries.filter((q) => q.includes("FROM airport_metrics m"))).toHaveLength(1);
    expect(queries.filter((q) => q.includes("FROM table_meta"))).toHaveLength(1);
  });

  it("delay stats: legal limits live in `context`, not in a field named legalLimits", async () => {
    const o = await run(getDelayStats, { airports: ["SNA"] });
    const a = (o as unknown as { airports: Record<string, unknown>[] }).airports[0]!;
    expect(a).toHaveProperty("context");
    expect(a).not.toHaveProperty("legalLimits");
  });

  it("unmet demand: ratios keep 3 decimals, percentages 1", async () => {
    const o = (await run(getUnmetDemandProxies, { airport: "SFO" })) as unknown as {
      peerGap: { ratio: number };
      delay: { arrDelayPct: number };
    };
    expect(Math.abs(o.peerGap.ratio * 1000 - Math.round(o.peerGap.ratio * 1000))).toBeLessThan(1e-6);
    expect(o.delay.arrDelayPct).toBe(Math.round(o.delay.arrDelayPct * 10) / 10);
    expect(o.delay.arrDelayPct).toBeGreaterThan(1); // a percentage (e.g. 21.4), not a fraction
  });

  it("unmet demand: flights and seats vs 2019 are percents, like every other ...Pct field", async () => {
    const o = (await run(getUnmetDemandProxies, { airport: "SFO" })) as unknown as { supply: Record<string, number> };
    expect(Object.keys(o.supply)).toEqual([
      "departuresVs2019Pct",
      "seatsVs2019Pct",
      "classMedianDeparturesVs2019Pct",
      "classMedianSeatsVs2019Pct",
    ]);
    expect(o.supply.departuresVs2019Pct).toBe(-11); // 11% fewer departures than in 2019, not -0.11
    expect(o.supply.seatsVs2019Pct).toBe(-5.2);
  });

  it("delay stats: the model's copy names the congestion index by its scale, the page keeps `index`", async () => {
    const o = (await run(getDelayStats, { airports: ["LAX"] })) as unknown as {
      airports: { congestion: Record<string, unknown> }[];
      full: { airports: { congestion: { index: number; peerCount: number } }[] };
      assumptions: string[];
    };
    const c = o.airports[0]!.congestion;
    expect(c).not.toHaveProperty("index");
    expect(c).not.toHaveProperty("peerCount");
    expect(c).toMatchObject({ indexOutOf100: o.full.airports[0]!.congestion.index, peerHubs: o.full.airports[0]!.congestion.peerCount });
    expect(o.assumptions.join(" ")).toContain("'N of 100'");
  });

  it("assumptions are plain words: no field name of the result", async () => {
    const o = await run(scoreAirports, { region: "new-england" });
    expect(o.assumptions.join(" ")).not.toMatch(/classRank|classSize|topByClass|prizeNote|weightsPct/);
  });

  it("the table this project computes is not given another dataset's link", async () => {
    const o = (await run(scoreAirports, { region: "new-england" })) as unknown as {
      sources: { source: string; url?: string; caveat?: string }[];
    };
    const computed = o.sources.find((s) => s.source.startsWith("Scoring inputs"))!;
    expect(computed.url).toBeUndefined();
    expect(computed.caveat).toContain("computed by this project");
    expect(o.sources.filter((s) => s.url?.includes("taf.faa.gov"))).toHaveLength(1); // the FAA forecast itself
  });

  it("route mix: the alias note is kept, and an empty destination list is explained", async () => {
    const o = await run(getRouteMix, { airport: "LA" });
    expect(o.assumptions.join(" ")).toContain("I took LA as LAX");
    const r = (await run(getRouteMix, { airport: "ANC", year: 2024 })) as unknown as { topDestinations: unknown[] };
    expect(r.topDestinations).toEqual([]);
    expect((await run(getRouteMix, { airport: "ANC", year: 2024 })).assumptions.join(" ")).toContain("so none are listed for 2024");
  });

  it("a nationwide note says small hubs and larger", async () => {
    expect((await run(scoreAirports, {})).assumptions.join(" ")).toContain("small hubs and larger");
    expect(scoreAirports.description).not.toContain("medium hubs and up");
  });

  it("SQL-injection strings are rejected or find nothing, and the data is still there", async () => {
    const evil = ["'; DROP TABLE airport; --", "SFO' OR '1'='1", "%", "Robert'); DROP TABLE airport_metrics;--"];
    for (const s of evil) {
      const tries = [
        run(scoreAirports, { region: s }),
        run(scoreAirports, { state: s }),
        run(scoreAirports, { airports: [s] }),
        run(getDelayStats, { airports: [s] }),
        run(getRouteMix, { airport: s }),
        run(getUnmetDemandProxies, { airport: s }),
      ];
      for (const t of tries) await expect(t, s).rejects.toThrow();
    }
    expect((await data.all<{ n: number }>("SELECT COUNT(*) n FROM airport_metrics"))[0]!.n).toBe(402);
  });

  it("11 airports are rejected, 10 are fine", async () => {
    const eleven = ["ATL", "LAX", "ORD", "DFW", "DEN", "JFK", "SFO", "SEA", "LAS", "MCO", "BOS"];
    expect(scoreAirports.schema.safeParse({ airports: eleven }).success).toBe(false);
    expect(getDelayStats.schema.safeParse({ airports: eleven }).success).toBe(false);
    expect(scoreAirports.schema.safeParse({ airports: eleven.slice(0, 10) }).success).toBe(true);
  });

  it("a long-haul threshold that is not a multiple of 500 is rejected", () => {
    for (const mi of [2550, 2501, 0, 5500])
      expect(getRouteMix.schema.safeParse({ airport: "ANC", thresholdMi: mi }).success, String(mi)).toBe(false);
    expect(getRouteMix.schema.safeParse({ airport: "ANC", thresholdMi: 3000 }).success).toBe(true);
  });

  it("sortBy enplanements, nationwide: ATL first with 51,459,786 boardings", async () => {
    const o = await run(scoreAirports, { sortBy: "enplanements" });
    expect(o.full.rows![0]).toMatchObject({ iata: NATIONAL_BUSIEST_CY2025.locid, boardings2025: NATIONAL_BUSIEST_CY2025.enplanements });
  });

  it("an unknown place gets an error that lists what is supported", async () => {
    await expect(run(scoreAirports, { region: "Tri-State area" })).rejects.toThrow(
      /new-england.*pacific.*Bay Area, New York, Washington DC, Chicago, LA area/s,
    );
  });

  it('"LA" is taken as LAX and the answer says so', async () => {
    const o = await run(scoreAirports, { airports: ["LA"] });
    expect(o.full.rows![0]!.iata).toBe("LAX");
    expect(o.assumptions.join(" ")).toContain("I took LA as LAX");
  });

  it("route mix: ANC 2025 is 36,053 departures and 10.1% at 2,500 miles; the three thresholds are always shown", async () => {
    const o = (await run(getRouteMix, { airport: "ANC" })) as unknown as {
      departures: number;
      sharePct: number;
      sensitivity: { sharePct: number }[];
    };
    expect([o.departures, o.sharePct]).toEqual([36_053, 10.1]);
    expect(o.sensitivity.map((s) => s.sharePct)).toEqual([14.3, 10.1, 2.8]);
  });

  it("PIN: no seed row with verified:false changes any score; the verified rows change exactly fifteen airports", async () => {
    const scores = (rs: ReturnType<typeof rankAirports>) =>
      Object.fromEntries(rs.map((r) => [r.iata, [r.score, r.low, r.high, r.multiplier]]));
    const without = scores(rankAirports(await loadMetrics(data, [])));
    const asReported = scores(
      rankAirports(
        await loadMetrics(
          data,
          SEED_CONTEXT.map((r) => ({ ...r, verified: false })),
        ),
      ),
    );
    expect(asReported).toEqual(without);

    expect(SEED_CONTEXT.every((r) => r.quality === "primary" && r.sourceUrl.split("/").length > 4)).toBe(true); // a page, not a home page
    expect(SEED_CONTEXT.filter((r) => !r.verified)).toEqual([]);
    const live = scores(rankAirports(await loadMetrics(data, SEED_CONTEXT)));
    const changed = Object.keys(live)
      .filter((c) => JSON.stringify(live[c]) !== JSON.stringify(without[c]))
      .sort();
    expect(changed).toEqual([
      "BNA",
      "BOS",
      "CLT",
      "DAL",
      "DCA",
      "IAD",
      "JFK",
      "LGA",
      "LGB",
      "MCI",
      "MCO",
      "ORF",
      "PDX",
      "PIT",
      "SAN",
      "SLC",
      "SNA",
    ]);
    expect(Object.fromEntries(changed.map((c) => [c, [without[c]![0], live[c]![0]]]))).toEqual({
      BNA: [63, 44],
      BOS: [44, 31],
      CLT: [45, 31],
      DAL: [35, 26],
      DCA: [24, 18],
      IAD: [64, 45],
      JFK: [62, 46],
      LGA: [36, 19],
      LGB: [31, 21],
      MCI: [44, 30],
      MCO: [66, 46],
      ORF: [66, 47],
      PDX: [65, 45],
      PIT: [56, 39],
      SAN: [43, 27],
      SLC: [52, 36],
      SNA: [43, 29],
    });
  });

  it("score_airports: classRank is national inside the hub class; mixed classes get topByClass and a prizeNote", async () => {
    type Row = { iata: string; hub: string; score: number; classRank: number; classSize: number; addedBoardingsTo2035: number };
    type Top = { hub: string; hubName: string; top: { iata: string; score: number; classRank: number; addedBoardingsTo2035: number }[] };
    const o = (await run(scoreAirports, { region: "new-england" })) as unknown as {
      rows: Row[];
      topByClass: Top[];
      prizeNote: string;
      full: { rows: Row[]; topByClass: Top[]; prizeNote: string };
      assumptions: string[];
    };
    const row = (c: string) => o.rows.find((r) => r.iata === c)!;
    expect([row("BGR").classRank, row("BGR").classSize]).toEqual([2, 254]); // national place among non-hubs, not the place in New England
    expect([row("PWM").classRank, row("PWM").classSize]).toEqual([5, 79]);
    expect([row("BOS").classRank, row("BOS").classSize]).toEqual([25, 30]);
    expect(o.rows.every((r) => typeof r.addedBoardingsTo2035 === "number")).toBe(true);
    expect(o.topByClass.map((t) => [t.hub, t.hubName, t.top.map((r) => r.iata)])).toEqual([
      ["L", "large", []], // BOS is airside: not a terminal opportunity
      ["M", "medium", ["BDL"]],
      ["S", "small", ["PWM", "BTV", "HVN"]],
      ["N", "non-hub", ["BGR", "MVY", "ORH"]],
    ]);
    expect(o.prizeNote).toBe(
      "BGR leads on score (81); its absolute prize is smaller: +103,055 boardings by 2035 vs BOS +5,612,088, the largest in this list " +
        "(BOS: score 31, Airfield-constrained: capacity play is airside, not terminal). A score ranks an airport inside its hub class; it does not measure size.",
    );
    expect([o.full.topByClass, o.full.prizeNote]).toEqual([o.topByClass, o.prizeNote]);
    expect(o.full.rows.find((r) => r.iata === "BGR")).toMatchObject({ classRank: 2, classSize: 254 });
    // the note's numbers are tool data, so an answer may repeat them
    expect(
      checkAnswer(
        "BGR leads on score; the absolute prize is small (+103,055 vs BOS +5.6M).",
        collectNumbers(dataOnly({ rows: o.rows, prizeNote: o.prizeNote })),
      ).unverified,
    ).toEqual([]);

    // one hub class: no per-class list; the leader also has the largest gain
    const large = (await run(scoreAirports, { airports: ["MIA", "SEA"] })) as unknown as { topByClass?: Top[]; prizeNote: string };
    expect(large.topByClass).toBeUndefined();
    expect(large.prizeNote).toMatch(
      /^MIA leads on score \(65\); its absolute prize is smaller: \+6,425,876 boardings by 2035 vs SEA \+6,705,129/,
    );
    const one = (await run(scoreAirports, { airports: ["BGR"] })) as unknown as { prizeNote?: string };
    expect(one.prizeNote).toBeUndefined();

    // a forecast can fall: the sign is written once ("-1,862", never "+-1,862"), and nobody "has the largest gain" when no one gains
    const mixed = (await run(scoreAirports, { airports: ["FLG", "MHT"] })) as unknown as { prizeNote: string };
    expect(mixed.prizeNote).toMatch(
      /^FLG leads on score \(32\); its absolute prize is smaller: -1,862 boardings by 2035 vs MHT \+114,449, the largest in this list/,
    );
    const falling = (await run(scoreAirports, { airports: ["LBE", "PBG"] })) as unknown as { prizeNote: string };
    expect(falling.prizeNote).toBe(
      "PBG leads on score (37), but no airport in this list is forecast to add boardings by 2035 (PBG: -9,769).",
    );
    for (const o of [mixed, falling]) expect(o.prizeNote).not.toMatch(/\+-|largest forecast gain/);
  });

  it("score_airports says how far the hand-made list reaches: recent projects are known for a counted set of airports", async () => {
    const o = await run(scoreAirports, { region: "new-england" });
    const line = o.assumptions.find((a) => a.includes("hand-made list"))!;
    expect(line).toContain("a hand-made list of 19 airports");
    expect(line).toContain("each of its 24 rows was checked against its primary source");
    expect(line).toContain("Recent projects are known for 12 airports (BOS, LGA, SLC, MCI, PIT, PDX, MCO, IAD, ORF, BNA, SAN, CLT)");
    // the same counts as data in the model's copy, so the number guard lets an answer quote them (assumptions are prose: the guard does not read them)
    const { full: _full, assumptions: _a, sources: _s, ...forModel } = o as unknown as Record<string, unknown>;
    expect(forModel.seedCoverage).toEqual({ airports: 19, rows: 24, verified: 24, projectAirports: 12 });
    expect(seedCoverage(SEED_CONTEXT)).toEqual(forModel.seedCoverage);
    const guard = (text: string, src: object) => checkAnswer(text, collectNumbers(dataOnly(src))).unverified;
    expect(guard("The hand-made list covers 19 airports in 24 rows, all 24 verified.", forModel)).toEqual([]);
    // without seedCoverage the counts are not data. One airport, so that no score or rank in the rows happens to equal a count.
    const one = await run(scoreAirports, { airports: ["BGR"] });
    const { full: _f1, assumptions: _a1, sources: _s1, seedCoverage: _c, ...without } = one as unknown as Record<string, unknown>;
    expect(guard("The hand-made list covers 19 airports in 24 rows.", { ...without, seedCoverage: _c })).toEqual([]);
    expect(guard("The hand-made list covers 19 airports in 24 rows.", without)).not.toEqual([]);
  });

  it("delay stats: LAX 20.99% and SNA 21.01% are named a tie; SFO (26.21%) is not tied with either", async () => {
    const o = (await run(getDelayStats, { airports: ["LAX", "SNA", "SFO"] })) as unknown as { ties: string[]; assumptions: string[] };
    expect(o.ties).toEqual([
      "LAX and SNA departure delay rates (20.99% and 21.01%) are 0.02 points apart, under 0.5: a tie. Do not call either airport better or worse on this measure.",
    ]);
    expect(o.assumptions.join(" ")).toContain("less than 0.5 percentage points apart are a tie");
    expect(((await run(getDelayStats, { airports: ["LAX"] })) as unknown as { ties: string[] }).ties).toEqual([]);
  });

  it("delay stats: two or more airports come with the gap between every two, a tie flag and the higher one; no gap for a missing index", async () => {
    type Gap = { pointsApart: number; tie: boolean; higher: string | null };
    type Pairs = { pairs: { airports: string[]; departuresLate?: Gap; arrivalsLate?: Gap; congestionIndex?: Gap }[] };
    const two = (await run(getDelayStats, { airports: ["LAX", "SNA"] })) as unknown as Pairs & { full: Pairs };
    expect(two.pairs).toEqual([
      {
        airports: ["LAX", "SNA"],
        departuresLate: { pointsApart: 0.02, tie: true, higher: null }, // 20.99 and 21.01: under 0.5, so neither is "higher"
        arrivalsLate: { pointsApart: 1.68, tie: false, higher: "LAX" },
        congestionIndex: { pointsApart: 14, tie: false, higher: "LAX" },
      },
    ]);
    expect(two.full.pairs).toEqual(two.pairs);
    expect(two.pairs[0]).not.toHaveProperty("temporaryEvent"); // neither airport has an event in the window
    const three = (await run(getDelayStats, { airports: ["LAX", "SNA", "SFO"] })) as unknown as Pairs;
    expect(three.pairs.map((p) => p.airports)).toEqual([
      ["LAX", "SNA"],
      ["LAX", "SFO"],
      ["SNA", "SFO"],
    ]);
    // BGR is a non-hub: it has no congestion index, so that gap is left out and the delay gaps stay
    const small = ((await run(getDelayStats, { airports: ["LAX", "BGR"] })) as unknown as Pairs).pairs[0]!;
    expect(small.congestionIndex).toBeUndefined();
    expect(small.departuresLate).toBeDefined();
    // one airport has no pair; more than 5 would be more pairs than airports: the field is left out, in the model's copy and in `full`
    const one = (await run(getDelayStats, { airports: ["LAX"] })) as unknown as { full: object };
    expect(one).not.toHaveProperty("pairs");
    expect(one.full).not.toHaveProperty("pairs");
    const six = { airports: ["LAX", "SNA", "SFO", "BOS", "DEN", "SEA"] };
    for (const airports of [six.airports, [...six.airports, "ATL", "ORD", "DFW", "JFK"]]) {
      const many = (await run(getDelayStats, { airports })) as unknown as { airports: unknown[]; ties: string[]; full: object };
      expect(many.airports).toHaveLength(airports.length);
      expect(many).not.toHaveProperty("pairs");
      expect(many.full).not.toHaveProperty("pairs");
      expect(Array.isArray(many.ties)).toBe(true); // the tie sentences are still there for a long list
    }
    expect(((await run(getDelayStats, { airports: six.airports.slice(0, 5) })) as unknown as Pairs).pairs).toHaveLength(10);
  });

  it("a pair names the airports with a temporary event in the window, so the gap carries the caveat", async () => {
    type Pairs = { pairs: { airports: string[]; temporaryEvent?: string[] }[] };
    const o = (await run(getDelayStats, { airports: ["LAX", "SFO", "SNA"] })) as unknown as Pairs;
    expect(o.pairs.map((p) => [p.airports.join("-"), p.temporaryEvent])).toEqual([
      ["LAX-SFO", ["SFO"]],
      ["LAX-SNA", undefined],
      ["SFO-SNA", ["SFO"]],
    ]);
  });

  it("the number guard takes the gaps as tool data: no calculate call is needed to quote them", async () => {
    const { full: _full, ...forModel } = (await run(getDelayStats, { airports: ["LAX", "SNA"] })) as Record<string, unknown>;
    const answer =
      "Departures: 0.02 percentage points apart, a tie. Arrivals: LAX is 1.68 points higher. Index: 64 of 100 against 50, 14 points apart.";
    expect(checkAnswer(answer, collectNumbers(dataOnly(forModel))).unverified).toEqual([]);
    // the same answer without `pairs`: only the tied gap is known (the `ties` sentence has it); the other two are numbers no tool returned
    const { pairs: _pairs, ...without } = forModel;
    expect(checkAnswer(answer, collectNumbers(dataOnly(without))).unverified).toEqual(["1.68", "14"]);
    // a gap the tool did not return is still blocked
    expect(checkAnswer("Arrivals are 3.4 points apart.", collectNumbers(dataOnly(forModel))).unverified).toEqual(["3.4"]);
  });

  it("a city name taken as one airport works in every data tool, and the result says what it was taken as", async () => {
    type Delay = { airports: { airport: string }[]; assumptions: string[] };
    const o = (await run(getDelayStats, { airports: ["LA", "Santa Ana"] })) as unknown as Delay;
    expect(o.airports.map((a) => a.airport)).toEqual(["LAX", "SNA"]);
    expect(o.assumptions).toEqual(expect.arrayContaining(["I took LA as LAX.", "I took Santa Ana as SNA."]));
    const codesOf = async (airports: string[]) =>
      ((await run(getDelayStats, { airports })) as unknown as Delay).airports.map((a) => a.airport);
    expect(await codesOf(["Los Angeles", "Orange County"])).toEqual(["LAX", "SNA"]);
    expect(await codesOf(["los angeles international airport", " santa  ana airport "])).toEqual(["LAX", "SNA"]);
    expect(await codesOf(["LA", "LAX", "lax"])).toEqual(["LAX"]); // one airport named three ways is one airport
    expect(((await run(getRouteMix, { airport: "Anchorage" })) as unknown as { airport: string }).airport).toBe("ANC");
    expect(((await run(getUnmetDemandProxies, { airport: "Santa Ana" })) as unknown as { airport: string }).airport).toBe("SNA");
    const ranked = (await run(scoreAirports, { airports: ["Los Angeles", "SNA"] })) as Out;
    expect(ranked.full.rows!.map((r) => r.iata).sort()).toEqual(["LAX", "SNA"]);
  });

  it("any other name is refused, never guessed: a city with more than one airport, a name, a part of a name", async () => {
    // Portland is PDX or PWM, Springfield is in Missouri or Illinois, and "Washington" is a state and a city
    for (const name of ["Portland", "Springfield", "Washington", "Santa", "Los Angeles County", "John Wayne", "Boston"]) {
      await expect(run(getDelayStats, { airports: ["LAX", name] }), name).rejects.toThrow(/is not an airport code.*lookup_airport/);
      await expect(run(getRouteMix, { airport: name }), name).rejects.toThrow(/is not an airport code.*lookup_airport/);
    }
    await expect(run(getUnmetDemandProxies, { airport: "x".repeat(41) })).rejects.toThrow(); // the schema: 40 characters at most
  });

  it("a metro area: the list tool opens it into its airports and says so; a tool for one airport asks which one", async () => {
    const o = (await run(getDelayStats, { airports: ["Bay Area", "SFO"] })) as unknown as {
      airports: { airport: string }[];
      assumptions: string[];
    };
    expect(o.airports.map((a) => a.airport)).toEqual(["SFO", "OAK", "SJC"]);
    expect(o.assumptions).toContain("Bay Area taken as its commercial airports SFO, OAK, SJC.");
    await expect(run(getRouteMix, { airport: "Chicago" })).rejects.toThrow('"Chicago" is a metro area with several airports (ORD, MDW)');
    // a metro area given twice, or next to one of its airports: each airport once, and the note once
    const twice = (await run(getDelayStats, { airports: ["Bay Area", "OAK", "Bay Area", "LA", "LA"] })) as unknown as typeof o;
    expect(twice.airports.map((a) => a.airport)).toEqual(["SFO", "OAK", "SJC", "LAX"]);
    expect(twice.assumptions.filter((a) => a.startsWith("Bay Area taken as"))).toHaveLength(1);
    expect(twice.assumptions.filter((a) => a === "I took LA as LAX.")).toHaveLength(1);
    // the LA area is its five airports, in both list tools; "LA" alone stays LAX
    const la = (await run(getDelayStats, { airports: ["LA area"] })) as unknown as typeof o;
    expect(la.airports.map((a) => a.airport)).toEqual(["LAX", "BUR", "LGB", "ONT", "SNA"]);
    expect(la.assumptions).toContain("LA area taken as its commercial airports LAX, BUR, LGB, ONT, SNA.");
    const ranked = (await run(scoreAirports, { region: "Los Angeles area" })) as Out;
    expect(ranked.full.rows!.map((r) => r.iata).sort()).toEqual(["BUR", "LAX", "LGB", "ONT", "SNA"]);
    await expect(run(getRouteMix, { airport: "LA area" })).rejects.toThrow('"LA area" is a metro area with several airports');
    // three metro areas and two airports are 10: at the limit. The limit counts airports after the metro areas are opened
    const ten = ["Bay Area", "New York", "Chicago", "BOS", "DEN"];
    expect(((await run(getDelayStats, { airports: ten })) as unknown as typeof o).airports).toHaveLength(10);
    await expect(run(getDelayStats, { airports: [...ten, "SEA"] })).rejects.toThrow("that is 11 airports; give at most 10");
    const four = ["Bay Area", "New York", "Washington DC", "Chicago"];
    await expect(run(getDelayStats, { airports: four })).rejects.toThrow("that is 11 airports; give at most 10");
    await expect(run(scoreAirports, { airports: [...four, "LA area"] })).rejects.toThrow("that is 16 airports; give at most 10");
  });

  it("delay stats: SFO carries the temporary runway-closure caveat with both arrival figures; LAX has none", async () => {
    const o = (await run(getDelayStats, { airports: ["SFO", "LAX"] })) as unknown as {
      airports: { temporaryEvent?: { arrDelayPctFullWindow: number; arrDelayPctOutsideEvent: number } }[];
    };
    expect(o.airports[0]!.temporaryEvent).toMatchObject({ arrDelayPctFullWindow: 34.86, arrDelayPctOutsideEvent: 24.64 });
    expect(o.airports[1]).not.toHaveProperty("temporaryEvent");
  });

  it("the model's copy has confidence and weights as whole percents, so '100% confidence' is a returned number; `full` keeps fractions", async () => {
    const o = (await run(scoreAirports, { region: "new-england" })) as unknown as {
      rows: Record<string, unknown>[];
      weightsPct: Record<string, number>;
      full: { rows: { iata: string; confidence: number }[]; weights: Record<string, number> };
    };
    const bgr = o.rows.find((r) => r.iata === "BGR")!;
    expect(bgr.confidencePct).toBe(100);
    expect(bgr).not.toHaveProperty("confidence");
    expect(o.weightsPct).toEqual({ growth: 30, pressure: 30, scale: 15, mix: 15, size: 10 });
    expect(o).not.toHaveProperty("weights");
    expect(o.full.rows.find((r) => r.iata === "BGR")!.confidence).toBe(1);
    expect(o.full.weights.growth).toBe(0.3);

    const { full: _full, ...forModel } = o;
    const seen = collectNumbers(dataOnly(forModel));
    expect(checkAnswer("BGR scores 81 with 100% confidence; growth and pressure carry 30% each.", seen).unverified).toEqual([]);
    // a weight of exactly 1 comes back as 100 too
    const one = (await run(scoreAirports, {
      region: "new-england",
      weights: { growth: 1, pressure: 0, scale: 0, mix: 0, size: 0 },
    })) as unknown as { weightsPct: Record<string, number> };
    expect(one.weightsPct.growth).toBe(100);
  });

  it("an invented 100% is still blocked where the tool returned no 100", async () => {
    const { full: _full, ...forModel } = (await run(getDelayStats, { airports: ["LAX", "SNA"] })) as Record<string, unknown>;
    expect(checkAnswer("100% of SNA flights were late", collectNumbers(dataOnly(forModel))).unverified).toEqual(["100%"]);
    // and a bare 1 next to real data does not unlock it
    expect(checkAnswer("100% of SNA flights were late", collectNumbers([...dataOnly(forModel), "1"])).unverified).toEqual(["100%"]);
  });

  it("the same input twice gives the same output", async () => {
    expect(await run(scoreAirports, { state: "CA" })).toEqual(await run(scoreAirports, { state: "CA" }));
  });
});
