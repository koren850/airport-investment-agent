// Regression pins on the real serving DB (G2, G3, G4, G11, G12). The numbers G3, G4, G11, G12 come from the first
// prototype of the score: they pin today's behaviour, they are not independent hand checks (only test/golden.ts rows are).
// G12 and the BOS part of G4 use a fixture with every seed row verified, so they do not depend on the live seed file.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { SEED_CONTEXT } from "../../src/core/data/context.js";
import { loadMetrics } from "../../src/core/data/metrics.js";
import { statesOf } from "../../src/core/data/regions.js";
import { normaliseWeights, rankAirports, scoreAirport } from "../../src/core/scoring/score.js";
import { unmetDemand } from "../../src/core/scoring/unmetDemand.js";
import { nodeStore } from "../../src/cli/nodeStore.js";

const FILE = join(import.meta.dirname, "../../data/serving.sqlite");
const verifiedFixture = SEED_CONTEXT.map((r) => ({ ...r, verified: true }));

describe.skipIf(!existsSync(FILE))("airport_metrics pins", async () => {
  const data = nodeStore(FILE);
  const live = await loadMetrics(data);
  const checked = await loadMetrics(data, verifiedFixture);
  const get = (rows: typeof live, c: string) => rows.find((r) => r.iata === c)!;

  it("G2 402 rows, DJT has a load factor, renamed codes are gone", () => {
    expect(live).toHaveLength(402);
    expect(get(live, "DJT").loadFactor).toBeGreaterThan(0.5);
    for (const c of ["PBI", "IWA", "GPI", "BVU"]) expect(live.some((r) => r.iata === c), c).toBe(false);
  });

  it("G3 New England: BGR and PWM are the top two and both Strong candidates", () => {
    const ne = statesOf("new-england")!;
    const top = rankAirports(live.filter((r) => ne.includes(r.state ?? "")));
    expect(top.slice(0, 2).map((r) => [r.iata, r.verdict])).toEqual([["BGR", "Strong candidate"], ["PWM", "Strong candidate"]]);
    expect(top).toHaveLength(16);
  });

  it("G4 peak ratio uses both series (MHT 0.49, PSM 0.78); BOS has recent_project once verified", () => {
    expect(get(live, "MHT").peakRatio).toBeCloseTo(0.49, 2);
    expect(get(live, "PSM").peakRatio).toBeCloseTo(0.78, 2);
    expect(scoreAirport(get(checked, "BOS")).flags).toContain("recent_project");
  });

  it("G11 SFO peer gap 2.63M (+/- 0.01M), class median ratio 1.040", async () => {
    const u = (await unmetDemand(data, live, "SFO"))!;
    expect(u.peerGap.upperBoundEnplanements!).toBeGreaterThan(2_620_000);
    expect(u.peerGap.upperBoundEnplanements!).toBeLessThan(2_640_000);
    expect(u.peerGap.classMedianRatio).toBeCloseTo(1.04, 3);
  });

  it("G12 SNA verified: multiplier 0.574, constrained by law (never airside)", () => {
    const r = scoreAirport(get(checked, "SNA"));
    expect(r.multiplier).toBeCloseTo(0.574, 3);
    expect(r.opportunityType).toBe("constrained-by-law");
  });

  it("SNA live: cap and curfew are only reported, so only the short runway counts (0.85)", () => {
    const r = scoreAirport(get(live, "SNA"));
    expect(r.multiplier).toBe(0.85);
    expect(r.reported).toEqual(expect.arrayContaining(["cap_near", "curfew"]));
    expect(r.opportunityType).toBe("terminal");
  });

  it("BOS: airside either way (the flag comes from data); about 44 unverified, about 31 verified", () => {
    expect(scoreAirport(get(live, "BOS"))).toMatchObject({ opportunityType: "airside", score: 44 });
    expect(scoreAirport(get(checked, "BOS"))).toMatchObject({ opportunityType: "airside", score: 31 });
  });

  it("small base: a tiny airport keeps a score but loses growth inputs, so confidence is below 1", () => {
    const r = scoreAirport(get(live, "HYA"));
    expect(r.flags).toContain("small_base");
    expect(Number.isFinite(r.confidence)).toBe(true);
    expect(r.confidence).toBeCloseTo(0.78, 2);
  });

  it("same input twice gives the same output; one weight changed changes the order", () => {
    const ne = live.filter((r) => (statesOf("new-england") as string[]).includes(r.state ?? ""));
    const order = (w = normaliseWeights({})) => rankAirports(ne, w).map((r) => r.iata).join();
    expect(order()).toBe(order());
    expect(order(normaliseWeights({ size: 0.6 }))).not.toBe(order());
  });
});
