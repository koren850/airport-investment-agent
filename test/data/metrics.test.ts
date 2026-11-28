// Regression pins on the real serving DB (G2, G3, G4, G11, G12). The numbers G3, G4, G11, G12 come from the first
// prototype of the score: they pin today's behaviour, they are not independent hand checks (only test/golden.ts rows are).
// The `asReported` fixture marks every seed row unverified, to show what the flags alone do.
import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { DELAY_EVENTS, SEED_CONTEXT, type DelayEvent } from "../../src/core/data/context.js";
import { arrDelayRateOf, loadMetrics } from "../../src/core/data/metrics.js";
import type { DataStore } from "../../src/core/data/store.js";
import { statesOf } from "../../src/core/data/regions.js";
import { normaliseWeights, rankAirports, scoreAirport } from "../../src/core/scoring/score.js";
import { eventCaveat } from "../../src/core/scoring/congestion.js";
import { unmetDemand } from "../../src/core/scoring/unmetDemand.js";
import { nodeStore } from "../../src/cli/nodeStore.js";

const FILE = join(import.meta.dirname, "../../data/serving.sqlite");
const reportedFixture = SEED_CONTEXT.map((r) => ({ ...r, verified: false }));

describe.skipIf(!existsSync(FILE))("the arrival delay column, under its new and its old name", () => {
  const real = nodeStore(FILE);
  /** The real data with the airport_metrics rows rewritten, as a table of another build would give them. */
  const withRows = (version: string, rewrite: (row: Record<string, unknown>) => Record<string, unknown>): DataStore => ({
    version,
    all: async <T>(sql: string, params?: unknown[]) => {
      const rows = await real.all<Record<string, unknown>>(sql, params);
      return (sql.includes("FROM airport_metrics m") ? rows.map(rewrite) : rows) as T[];
    },
  });
  const oldName = withRows("old-name", ({ arrDelayRate, ...rest }) => ({ ...rest, arrDelayPct: arrDelayRate }));
  const neither = withRows("neither", ({ arrDelayRate: _dropped, ...rest }) => rest);
  const picture = (rows: Awaited<ReturnType<typeof loadMetrics>>) => rankAirports(rows).map((r) => [r.iata, r.score, r.flags, r.verdict]);

  it("the shipped data/serving.sqlite has the column the code reads", async () => {
    const columns = (await real.all<{ name: string }>("PRAGMA table_info(airport_metrics)")).map((c) => c.name);
    expect(columns).toContain("arrDelayRate");
    expect(columns).not.toContain("arrDelayPct");
  });
  it("a table that still calls it arrDelayPct gives the same rows, scores and flags, and the old name is not passed on", async () => {
    const [now, before] = [await loadMetrics(real), await loadMetrics(oldName)];
    expect(before.find((r) => r.iata === "BOS")!.arrDelayRate).toBe(now.find((r) => r.iata === "BOS")!.arrDelayRate);
    expect(before.some((r) => "arrDelayPct" in r)).toBe(false);
    expect(picture(before)).toEqual(picture(now));
    expect(picture(before).find(([iata]) => iata === "BOS")![2]).toContain("airside_delay"); // the flag a silent mismatch would drop
  });
  it("a table with neither column is refused, loudly", async () => {
    await expect(loadMetrics(neither)).rejects.toThrow(/neither an arrDelayRate nor an arrDelayPct column/);
  });
  it("reads either name, the new one first; an empty value is undefined", () => {
    expect([arrDelayRateOf({ arrDelayRate: 0.2 }), arrDelayRateOf({ arrDelayPct: 0.3 }), arrDelayRateOf({ arrDelayRate: null })]).toEqual([
      0.2,
      0.3,
      undefined,
    ]);
    expect(() => arrDelayRateOf({ iata: "BOS" })).toThrow();
  });
});

describe.skipIf(!existsSync(FILE))("airport_metrics pins", async () => {
  const data = nodeStore(FILE);
  const live = await loadMetrics(data);
  const asReported = await loadMetrics(data, reportedFixture);
  const get = (rows: typeof live, c: string) => rows.find((r) => r.iata === c)!;

  it("G2 402 rows, DJT has a load factor, renamed codes are gone", () => {
    expect(live).toHaveLength(402);
    expect(get(live, "DJT").loadFactor).toBeGreaterThan(0.5);
    for (const c of ["PBI", "IWA", "GPI", "BVU"])
      expect(
        live.some((r) => r.iata === c),
        c,
      ).toBe(false);
  });

  it("G3 New England: BGR and PWM are the top two and both Strong candidates", () => {
    const ne = statesOf("new-england")!;
    const top = rankAirports(live.filter((r) => ne.includes(r.state ?? "")));
    expect(top.slice(0, 2).map((r) => [r.iata, r.verdict])).toEqual([
      ["BGR", "Strong candidate"],
      ["PWM", "Strong candidate"],
    ]);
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
    expect(r).toMatchObject({
      score: 29,
      opportunityType: "constrained-by-law",
      verdict: "Constrained by law (cap, curfew or slots): not a terminal play",
    });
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
    expect(scoreAirport(get(live, "JFK"))).toMatchObject({
      score: 46,
      multiplier: 0.75,
      flags: ["slot_controlled"],
      rule: "law",
      verdict: "Constrained by law (cap, curfew or slots): not a terminal play",
    });
    // airside and slots together: the airside rule comes first. LGA also has a recent project (Terminal C completed 2024): 0.75 x 0.7 x 0.7
    expect(scoreAirport(get(live, "LGA"))).toMatchObject({
      score: 19,
      opportunityType: "airside",
      flags: ["slot_controlled", "airside_delay", "recent_project"],
    });
    expect(scoreAirport(get(asReported, "LGA"))).toMatchObject({ score: 36, reported: ["slot_controlled", "recent_project"] });
    expect(scoreAirport(get(live, "DCA"))).toMatchObject({
      score: 18,
      opportunityType: "airside",
      flags: ["slot_controlled", "airside_delay"],
    });
    for (const c of ["ORD", "LAX", "EWR", "SFO"]) expect(scoreAirport(get(live, c)).flags, c).not.toContain("slot_controlled");
  });

  it("SFO: the 12-month arrival delay is shown with and without the 2026 runway closure (G7 34.86% vs G13 24.64%)", async () => {
    const e = (await unmetDemand(data, live, "SFO"))!.delay.temporaryEvent!;
    expect(e).toMatchObject({
      eventMonths: "Apr 2026 - Sep 2026",
      arrDelayPctFullWindow: 34.86,
      arrDelayPctOutsideEvent: 24.64,
      nasMinPerArrivalFullWindow: 11.04,
      nasMinPerArrivalOutsideEvent: 7.14,
      monthsOutsideEvent: 6,
      airsideThresholdsMetOutsideEvent: false,
    });
    expect(e.note).toContain("34.86% over the full window, 24.64% in the 6 months outside the event");
    expect((await unmetDemand(data, live, "LAX"))!.delay.temporaryEvent).toBeUndefined();
  });

  it("SFO: the airside test fails outside the runway closure, so the flag is shown (airside_event) and not applied: 60, not 42", async () => {
    expect(scoreAirport(get(live, "SFO"))).toMatchObject({
      score: 60,
      multiplier: 1,
      flags: ["airside_event"],
      opportunityType: "terminal",
      verdict: "Watchlist",
    });
    const noEvent = await loadMetrics(data, SEED_CONTEXT, []); // the same data read as if no event were known
    expect(scoreAirport(get(noEvent, "SFO"))).toMatchObject({ score: 42, flags: ["airside_delay"], opportunityType: "airside" });
    // only the airport with an event carries the outside-event figures
    expect(live.filter((r) => r.monthsOutsideEvent !== undefined).map((r) => [r.iata, r.monthsOutsideEvent])).toEqual([["SFO", 6]]);
    expect(get(live, "SFO").arrDelayRateOutsideEvent).toBeCloseTo(0.2464, 4);
    expect(get(live, "SFO").nasPerArrOutsideEvent).toBeCloseTo(7.14, 2);
  });

  it("two events at one airport are excluded together, in either order; the caveat and the scorer read the same months", async () => {
    const closure = DELAY_EVENTS.find((e) => e.iata === "SFO")!;
    const winter: DelayEvent = { ...closure, from: 202512, to: 202601, what: "a second, made-up event" };
    const sfoOf = async (events: DelayEvent[]) => get(await loadMetrics(data, SEED_CONTEXT, events), "SFO");
    const [ab, ba] = [await sfoOf([closure, winter]), await sfoOf([winter, closure])];
    // 12 months - 6 (Apr-Sep 2026) - 2 (Dec 2025, Jan 2026) = 4, whichever event is listed first
    expect(ab.monthsOutsideEvent).toBe(4);
    expect([ba.monthsOutsideEvent, ba.arrDelayRateOutsideEvent, ba.nasPerArrOutsideEvent]).toEqual([
      ab.monthsOutsideEvent,
      ab.arrDelayRateOutsideEvent,
      ab.nasPerArrOutsideEvent,
    ]);
    expect(ab.arrDelayRateOutsideEvent).not.toBeCloseTo(get(live, "SFO").arrDelayRateOutsideEvent!, 4); // not the one-event figure
    expect(scoreAirport(ba)).toEqual(scoreAirport(ab));
    const c = (await eventCaveat(data, "SFO", 202510, 202609, [winter, closure]))!;
    expect(c).toMatchObject({ monthsOutsideEvent: 4, eventMonths: "Dec 2025 - Jan 2026, Apr 2026 - Sep 2026" });
    expect(c.arrDelayPctOutsideEvent).toBeCloseTo(ab.arrDelayRateOutsideEvent! * 100, 2);
    expect(c.airsideThresholdsMetOutsideEvent).toBe(scoreAirport(ab).flags.includes("airside_delay"));
  });

  it("an event that covers the whole window leaves no evidence of a lasting limit: airside_event, with a caveat that says so", async () => {
    const closure = DELAY_EVENTS.find((e) => e.iata === "SFO")!;
    const always: DelayEvent = { ...closure, from: 202501, to: 202612 };
    const sfo = get(await loadMetrics(data, SEED_CONTEXT, [always]), "SFO");
    expect([sfo.monthsOutsideEvent, sfo.arrDelayRateOutsideEvent, sfo.nasPerArrOutsideEvent]).toEqual([0, undefined, undefined]);
    expect(scoreAirport(sfo)).toMatchObject({ score: 60, flags: ["airside_event"], multiplier: 1 });
    const c = (await eventCaveat(data, "SFO", 202510, 202609, [always]))!;
    expect(c).toMatchObject({
      monthsOutsideEvent: 0,
      arrDelayPctOutsideEvent: null,
      nasMinPerArrivalOutsideEvent: null,
      airsideThresholdsMetOutsideEvent: false,
      eventMonths: "Oct 2025 - Sep 2026",
    });
    expect(c.note).toContain("The event covers the whole window, so there is no month outside it to compare with.");
    expect(c.note).toContain("the score lists the flag as airside_event and does not apply it");
  });

  it("the caveat says what the flag does: applied, shown only, or not involved when the full window never passed the test", async () => {
    const closure = DELAY_EVENTS.find((e) => e.iata === "SFO")!;
    const sfo = (await eventCaveat(data, "SFO", 202510, 202609))!;
    expect(sfo.note).toContain(
      "On the months outside the event the airside_delay thresholds are not met, so the score lists the flag as airside_event and does not apply it.",
    );
    // ORD passes on the full window and without one made-up month: the flag applies
    const ord = (await eventCaveat(data, "ORD", 202510, 202609, [{ ...closure, iata: "ORD", from: 202604, to: 202604 }]))!;
    expect([ord.airsideThresholdsMetOutsideEvent, ord.monthsOutsideEvent]).toEqual([true, 11]);
    expect(ord.note).toContain("still met, so the airside flag applies to the score");
    // LAX never passes: no flag to talk about
    const lax = (await eventCaveat(data, "LAX", 202510, 202609, [{ ...closure, iata: "LAX" }]))!;
    expect(lax.note).toContain("not met on the full window either, so no airside flag is involved");
    expect(lax.note).not.toContain("airside_event");
    const laxRow = get(await loadMetrics(data, SEED_CONTEXT, [{ ...closure, iata: "LAX" }]), "LAX");
    expect(scoreAirport(laxRow).flags).toEqual(scoreAirport(get(live, "LAX")).flags);
  });

  it("recent projects: a terminal opened in the last 3 years reads 'Capacity just added' (MCO 66 to 46); a note (DEN) changes nothing", () => {
    expect(scoreAirport(get(live, "MCO"))).toMatchObject({
      score: 46,
      multiplier: 0.7,
      flags: ["recent_project"],
      rule: "recent_project",
      verdict: "Capacity just added",
    });
    expect(scoreAirport(get(asReported, "MCO"))).toMatchObject({ score: 66, verdict: "Strong candidate", reported: ["recent_project"] });
    // DEN's new security checkpoints are a note: processing capacity, not gates
    expect(scoreAirport(get(live, "DEN"))).toMatchObject({ score: 73, multiplier: 1, flags: [], verdict: "Strong candidate" });
    expect(get(live, "DEN").notes!.join(" ")).toContain("not counted as a recent project");
    expect(scoreAirport(get(live, "BNA"))).toMatchObject({ score: 44, multiplier: 0.7, flags: ["recent_project"], reported: [] });
    expect(scoreAirport(get(asReported, "BNA"))).toMatchObject({ score: 63, multiplier: 1, reported: ["recent_project"] });
  });

  it("legal limits beyond the FAA slot list: DAL's 20-gate cap counts like a cap that is near (35 to 26), LGB has city flight slots and night hours (31 to 21), SAN a departure curfew", () => {
    expect(scoreAirport(get(live, "DAL"))).toMatchObject({
      score: 26,
      multiplier: 0.75,
      flags: ["cap_near", "carrier_concentration"],
      rule: "law",
    });
    expect(scoreAirport(get(asReported, "DAL"))).toMatchObject({
      score: 35,
      multiplier: 1,
      reported: ["cap_near"],
      verdict: "Low priority",
    });
    expect(get(live, "DAL").notes!.join(" ")).toContain("a gate cap, not a passenger cap");
    expect(scoreAirport(get(live, "LGB"))).toMatchObject({
      score: 21,
      flags: ["slot_controlled", "curfew", "carrier_concentration"],
      rule: "law",
    });
    expect(scoreAirport(get(live, "LGB")).multiplier).toBeCloseTo(0.675, 3);
    // SAN: the curfew (x0.9) is a legal flag, but the larger cut is the new terminal (x0.7). The legal flags alone do not reach 0.75, so the verdict stays "Capacity just added".
    const san = scoreAirport(get(live, "SAN"));
    expect(san).toMatchObject({ score: 27, flags: ["recent_project", "curfew"], rule: "recent_project", verdict: "Capacity just added" });
    expect(san.multiplier).toBeCloseTo(0.63, 3);
  });

  it("small base: a tiny airport keeps a score but loses growth inputs, so confidence is below 1", () => {
    const r = scoreAirport(get(live, "HYA"));
    expect(r.flags).toContain("small_base");
    expect(Number.isFinite(r.confidence)).toBe(true);
    expect(r.confidence).toBeCloseTo(0.78, 2);
  });

  it("same input twice gives the same output; one weight changed changes the order", () => {
    const ne = live.filter((r) => (statesOf("new-england") as string[]).includes(r.state ?? ""));
    const order = (w = normaliseWeights({})) =>
      rankAirports(ne, { weights: w })
        .map((r) => r.iata)
        .join();
    expect(order()).toBe(order());
    expect(order(normaliseWeights({ size: 0.6 }))).not.toBe(order());
  });
});
