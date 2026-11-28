// Regression pins on the real serving DB (G2, G3, G4, G11, G12). The numbers G3, G4, G11, G12 come from the first
// prototype of the score: they pin today's behaviour, they are not independent hand checks (only test/golden.ts rows are).
// The `asReported` fixture marks every seed row unverified, to show what the flags alone do.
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
const reportedFixture = SEED_CONTEXT.map((r) => ({ ...r, verified: false }));

describe.skipIf(!existsSync(FILE))("airport_metrics pins", async () => {
  const data = nodeStore(FILE);
  const live = await loadMetrics(data);
  const asReported = await loadMetrics(data, reportedFixture);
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

  it("G4 peak ratio uses both series (MHT 0.49, PSM 0.78); BOS has recent_project (verified)", () => {
    expect(get(live, "MHT").peakRatio).toBeCloseTo(0.49, 2);
    expect(get(live, "PSM").peakRatio).toBeCloseTo(0.78, 2);
    const bos = scoreAirport(get(live, "BOS"));
    expect(bos.flags).toContain("recent_project");
    expect(bos.reported).toEqual([]);
  });

  it("G11 SFO peer gap 2.63M (+/- 0.01M), class median ratio 1.040", async () => {
    const u = (await unmetDemand(data, live, "SFO"))!;
    expect(u.peerGap.upperBoundEnplanements!).toBeGreaterThan(2_620_000);
    expect(u.peerGap.upperBoundEnplanements!).toBeLessThan(2_640_000);
    expect(u.peerGap.classMedianRatio).toBeCloseTo(1.04, 3);
  });

  it("G12 SNA live: 93.2% of the 2026-2030 cap is cap_near; 0.75 x 0.9 x 0.85 = 0.574, score 29, constrained by law (never airside)", () => {
    const r = scoreAirport(get(live, "SNA"));
    expect(get(live, "SNA").facts).toMatchObject({ capUtil: 0.932, curfew: true });
    expect(r.flags).toEqual(["cap_near", "short_runway", "curfew"]);
    expect(r.reported).toEqual([]);
    expect(r.multiplier).toBeCloseTo(0.57375, 6);
    expect(r).toMatchObject({ score: 29, opportunityType: "constrained-by-law", verdict: "Constrained by law (cap, curfew or slots): not a terminal play" });
  });

  it("the SNA cap ratio is 2025 passengers over the cap in force now (12.2M, 2026-2030); 0.91 against the conditional 12.5M, 0.96 against the 2025 cap", () => {
    const passengers2025 = 11_369_865;
    expect(Math.round((1000 * passengers2025) / 12_200_000) / 1000).toBe(0.932);
    expect((passengers2025 / 12_500_000).toFixed(2)).toBe("0.91");
    expect((passengers2025 / 11_800_000).toFixed(2)).toBe("0.96");
  });

  it("SNA with the same rows unverified: cap and curfew are only reported, so only the short runway counts (0.85, score 43)", () => {
    const r = scoreAirport(get(asReported, "SNA"));
    expect(r.multiplier).toBe(0.85);
    expect(r.reported).toEqual(expect.arrayContaining(["cap_near", "curfew"]));
    expect(r).toMatchObject({ score: 43, opportunityType: "terminal" });
  });

  it("BOS: airside either way (the flag comes from data); 31 live, 44 if the project row were unverified", () => {
    expect(scoreAirport(get(live, "BOS"))).toMatchObject({ opportunityType: "airside", score: 31 });
    expect(scoreAirport(get(asReported, "BOS"))).toMatchObject({ opportunityType: "airside", score: 44 });
  });

  it("slot control: JFK, LGA and DCA are flagged (x0.75); the schedule-reviewed airports ORD, LAX, EWR and SFO are not", () => {
    expect(scoreAirport(get(live, "JFK"))).toMatchObject({ score: 46, multiplier: 0.75, flags: ["slot_controlled"], rule: "law", verdict: "Constrained by law (cap, curfew or slots): not a terminal play" });
    // airside and slots together: the airside rule comes first. LGA also has a recent project (Terminal C completed 2024): 0.75 x 0.7 x 0.7
    expect(scoreAirport(get(live, "LGA"))).toMatchObject({ score: 19, opportunityType: "airside", flags: ["slot_controlled", "airside_delay", "recent_project"] });
    expect(scoreAirport(get(asReported, "LGA"))).toMatchObject({ score: 36, reported: ["slot_controlled", "recent_project"] });
    expect(scoreAirport(get(live, "DCA"))).toMatchObject({ score: 18, opportunityType: "airside", flags: ["slot_controlled", "airside_delay"] });
    for (const c of ["ORD", "LAX", "EWR", "SFO"]) expect(scoreAirport(get(live, c)).flags, c).not.toContain("slot_controlled");
  });

  it("SFO: the 12-month arrival delay is shown with and without the 2026 runway closure (G7 34.86% vs G13 24.64%)", async () => {
    const e = (await unmetDemand(data, live, "SFO"))!.delay.temporaryEvent!;
    expect(e).toMatchObject({ eventMonths: "Apr 2026 - Sep 2026", arrDelayPctFullWindow: 34.86, arrDelayPctOutsideEvent: 24.64, nasMinPerArrivalFullWindow: 11.04, nasMinPerArrivalOutsideEvent: 7.14, monthsOutsideEvent: 6, airsideThresholdsMetOutsideEvent: false });
    expect(e.note).toContain("34.86% over the full window, 24.64% in the 6 months outside the event");
    expect((await unmetDemand(data, live, "LAX"))!.delay.temporaryEvent).toBeUndefined();
  });

  it("SFO: the airside test fails outside the runway closure, so the flag is shown (airside_event) and not applied: 60, not 42", async () => {
    expect(scoreAirport(get(live, "SFO"))).toMatchObject({ score: 60, multiplier: 1, flags: ["airside_event"], opportunityType: "terminal", verdict: "Watchlist" });
    const noEvent = await loadMetrics(data, SEED_CONTEXT, []); // the same data read as if no event were known
    expect(scoreAirport(get(noEvent, "SFO"))).toMatchObject({ score: 42, flags: ["airside_delay"], opportunityType: "airside" });
    // only the airport with an event carries the outside-event figures
    expect(live.filter((r) => r.arrDelayPctOutsideEvent !== undefined).map((r) => r.iata)).toEqual(["SFO"]);
    expect(get(live, "SFO").arrDelayPctOutsideEvent).toBeCloseTo(0.2464, 4);
    expect(get(live, "SFO").nasPerArrOutsideEvent).toBeCloseTo(7.14, 2);
  });

  it("recent projects: a terminal opened in the last 3 years reads 'Capacity just added' (MCO 66 to 46); a reported one (BNA) and a note (DEN) change nothing", () => {
    expect(scoreAirport(get(live, "MCO"))).toMatchObject({ score: 46, multiplier: 0.7, flags: ["recent_project"], rule: "recent_project", verdict: "Capacity just added" });
    expect(scoreAirport(get(asReported, "MCO"))).toMatchObject({ score: 66, verdict: "Strong candidate", reported: ["recent_project"] });
    // DEN's new security checkpoints are a note: processing capacity, not gates
    expect(scoreAirport(get(live, "DEN"))).toMatchObject({ score: 73, multiplier: 1, flags: [], verdict: "Strong candidate" });
    expect(get(live, "DEN").notes!.join(" ")).toContain("not counted as a recent project");
    expect(scoreAirport(get(live, "BNA"))).toMatchObject({ score: 63, multiplier: 1, flags: ["recent_project"], reported: ["recent_project"] });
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
