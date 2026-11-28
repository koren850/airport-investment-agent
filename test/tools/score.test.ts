import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SEED_CONTEXT } from "../../src/core/data/context.js";
import { loadMetrics } from "../../src/core/data/metrics.js";
import { AuditLog } from "../../src/core/index.js";
import { airportTools, getDelayStats, getRouteMix, getUnmetDemandProxies, scoreAirports } from "../../src/core/tools/airportTools.js";
import { rankAirports } from "../../src/core/scoring/score.js";
import { nodeStore } from "../../src/cli/nodeStore.js";
import { NATIONAL_BUSIEST_CY2025 } from "../golden.js";

const FILE = join(import.meta.dirname, "../../data/serving.sqlite");

describe.skipIf(!existsSync(FILE))("the four data tools on serving.sqlite", () => {
  const data = nodeStore(FILE);
  const ctx = { data, audit: new AuditLog() };
  type Out = { assumptions: string[]; sources: unknown[]; full: { rows?: { iata: string; boardings2025: number; score: number }[] }; rows?: unknown[] };
  const run = async (tool: { schema: { parse(x: unknown): unknown }; run(i: never, c: typeof ctx): Promise<unknown> }, input: unknown) => (await tool.run(tool.schema.parse(input) as never, ctx)) as Out;

  it("the registry holds lookup_airport and the four tools", () => {
    expect(airportTools().map((t) => t.name)).toEqual(["lookup_airport", "score_airports", "get_delay_stats", "get_route_mix", "get_unmet_demand_proxies"]);
  });

  it("every tool returns at least 2 assumptions and its sources", async () => {
    const outs = [
      await run(scoreAirports, { region: "new-england" }), await run(getDelayStats, { airports: ["LAX", "SNA"] }),
      await run(getRouteMix, { airport: "ANC" }), await run(getUnmetDemandProxies, { airport: "SFO" }),
    ];
    for (const o of outs) {
      expect(o.assumptions.length).toBeGreaterThanOrEqual(2);
      expect(o.sources.length).toBeGreaterThan(0);
    }
  });

  it("the model copy has at most 8 rows; the full result keeps all of them", async () => {
    const o = await run(scoreAirports, { region: "new-england" });
    expect(o.rows).toHaveLength(8);
    expect(o.full.rows).toHaveLength(16);
  });

  it("SQL-injection strings are rejected or find nothing, and the data is still there", async () => {
    const evil = ["'; DROP TABLE airport; --", "SFO' OR '1'='1", "%", "Robert'); DROP TABLE airport_metrics;--"];
    for (const s of evil) {
      const tries = [
        run(scoreAirports, { region: s }), run(scoreAirports, { state: s }), run(scoreAirports, { airports: [s] }),
        run(getDelayStats, { airports: [s] }), run(getRouteMix, { airport: s }), run(getUnmetDemandProxies, { airport: s }),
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
    for (const mi of [2550, 2501, 0, 5500]) expect(getRouteMix.schema.safeParse({ airport: "ANC", thresholdMi: mi }).success, String(mi)).toBe(false);
    expect(getRouteMix.schema.safeParse({ airport: "ANC", thresholdMi: 3000 }).success).toBe(true);
  });

  it("sortBy enplanements, nationwide: ATL first with 51,459,786 boardings", async () => {
    const o = await run(scoreAirports, { sortBy: "enplanements" });
    expect(o.full.rows![0]).toMatchObject({ iata: NATIONAL_BUSIEST_CY2025.locid, boardings2025: NATIONAL_BUSIEST_CY2025.enplanements });
  });

  it("an unknown place gets an error that lists what is supported", async () => {
    await expect(run(scoreAirports, { region: "Bay Area" })).rejects.toThrow(/new-england.*pacific|pacific.*new-england/s);
  });

  it('"LA" is taken as LAX and the answer says so', async () => {
    const o = await run(scoreAirports, { airports: ["LA"] });
    expect(o.full.rows![0]!.iata).toBe("LAX");
    expect(o.assumptions.join(" ")).toContain("I took LA as LAX");
  });

  it("route mix: ANC 2025 is 36,053 departures and 10.1% at 2,500 miles; the three thresholds are always shown", async () => {
    const o = (await run(getRouteMix, { airport: "ANC" })) as unknown as { departures: number; sharePct: number; sensitivity: { sharePct: number }[] };
    expect([o.departures, o.sharePct]).toEqual([36_053, 10.1]);
    expect(o.sensitivity.map((s) => s.sharePct)).toEqual([14.3, 10.1, 2.8]);
  });

  it("PIN: no seed row with verified:false changes any score", async () => {
    const withSeed = rankAirports(await loadMetrics(data, SEED_CONTEXT));
    const without = rankAirports(await loadMetrics(data, []));
    expect(SEED_CONTEXT.every((r) => !r.verified)).toBe(true);
    const scores = (rs: typeof withSeed) => Object.fromEntries(rs.map((r) => [r.iata, [r.score, r.low, r.high, r.multiplier]]));
    expect(scores(withSeed)).toEqual(scores(without));
  });

  it("the same input twice gives the same output", async () => {
    expect(await run(scoreAirports, { state: "CA" })).toEqual(await run(scoreAirports, { state: "CA" }));
  });
});
