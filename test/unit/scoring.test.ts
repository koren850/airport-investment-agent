import { describe, expect, it } from "vitest";
import { CUTOFFS } from "../../src/core/scoring/config.js";
import {
  classRanks,
  passesAirside,
  percentile,
  rankAirports,
  scoreAirport,
  toPercentiles,
  type AirportMetrics,
  type RawMetrics,
} from "../../src/core/scoring/score.js";

// Five small hubs. Every "higher is better" input is 1..5, carrier share 0.5..0.1, boardings 100k..500k.
// So A is worst everywhere and E is best.
const raw = (iata: string, i: number): RawMetrics => ({
  iata,
  hub: "S",
  enpl: 100_000 * i,
  cagr19: i,
  cagr2y: i,
  tafCagr: i,
  loadFactor: i,
  upgauge: i,
  peakRatio: i,
  topShare: 0.6 - 0.1 * i,
});
const PEERS_S = ["A", "B", "C", "D", "E"].map((c, i) => raw(c, i + 1));
const [A, , C, , E] = toPercentiles(PEERS_S) as [AirportMetrics, AirportMetrics, AirportMetrics, AirportMetrics, AirportMetrics];
const without = (a: AirportMetrics, ...keys: (keyof AirportMetrics["pct"])[]): AirportMetrics => {
  const pct = { ...a.pct };
  for (const k of keys) delete pct[k];
  return { ...a, pct };
};
const P = [10, 20, 30, 40, 50];

describe("percentile (C3, mid-rank)", () => {
  it("T1 a value in the middle is 50", () => expect(percentile(30, P)).toBe(50));
  it("T2 top is 90 and bottom is 10", () => {
    expect(percentile(50, P)).toBe(90);
    expect(percentile(10, P)).toBe(10);
  });
  it("T3 inverted: the lowest value scores 90", () => expect(percentile(10, P, true)).toBe(90));
  it("T4 a value between two peers", () => expect(percentile(35, P)).toBe(60));
  it("T5 all equal is 50", () => expect(percentile(20, [20, 20, 20, 20, 20])).toBe(50));
  it("T6 fewer than 5 peers, or no value, is undefined", () => {
    expect(percentile(30, [10, 20, 30, 40])).toBeUndefined();
    expect(percentile(undefined, P)).toBeUndefined();
  });
});

describe("scoreAirport: score, confidence, range (C4)", () => {
  it("T9 best of five: all parts 90, base 86.5, score 87, Strong", () => {
    const r = scoreAirport(E);
    expect(Object.values(r.subs)).toEqual([90, 90, 90, 90]);
    expect(r.base).toBeCloseTo(86.5, 6);
    expect([r.score, r.confidence, r.verdict]).toEqual([87, 1, "Strong candidate"]);
  });
  it("T10 middle of five: base 50.5, score 51, Watchlist", () => {
    const r = scoreAirport(C);
    expect(r.base).toBeCloseTo(50.5, 6);
    expect([r.score, r.verdict]).toEqual([51, "Watchlist"]);
  });
  it("T11 worst of five: base 14.5, score 15, Low priority", () => {
    const r = scoreAirport(A);
    expect(r.base).toBeCloseTo(14.5, 6);
    expect([r.score, r.verdict]).toEqual([15, "Low priority"]);
  });
  it("T12 pressure missing: score 51, confidence 0.67, range 43-58", () => {
    const r = scoreAirport(without(C, "loadFactor", "upgauge", "peakRatio"));
    expect(r.base).toBeCloseTo(35.5 / 0.7, 6);
    expect(r.score).toBe(51);
    expect(r.confidence).toBeCloseTo(0.6 / 0.9, 6);
    expect([r.low, r.high]).toEqual([43, 58]);
  });
  it("T14 bug 1: all growth inputs missing gives 0.67, never NaN", () => {
    const r = scoreAirport(without(C, "cagr19", "cagr2y", "tafCagr"));
    expect(Number.isFinite(r.confidence)).toBe(true);
    expect(r.confidence).toBeCloseTo(0.6 / 0.9, 6);
  });
  it("T15 bug 2: no data at all is confidence 0 and no score", () => {
    const r = scoreAirport({ ...C, pct: {} });
    expect([r.confidence, r.score, r.verdict, r.opportunityType]).toEqual([0, null, "Insufficient data - not ranked", "insufficient"]);
  });
  it("T16 only boardings present: confidence 0.17, no score", () => {
    const r = scoreAirport({ ...C, pct: { enpl: 50 } });
    expect(r.confidence).toBeCloseTo(0.15 / 0.9, 6);
    expect(r.score).toBeNull();
  });
});

describe("constraints and verdict text (C5, C6)", () => {
  const sna = (capUtil: number): AirportMetrics => ({ ...C, hub: "M", maxRunwayFt: 5700, facts: { capUtil, curfew: true } });
  it("T17 SNA-like: cap_near + curfew + short runway = 0.574, constrained by law", () => {
    const r = scoreAirport(sna(0.91));
    expect(r.flags).toEqual(expect.arrayContaining(["cap_near", "curfew", "short_runway"]));
    expect(r.multiplier).toBeCloseTo(0.57375, 6);
    expect(r.opportunityType).toBe("constrained-by-law");
  });
  it("one legal x0.75 flag (slots, or a cap at 85-95%) is constrained by law at exactly 0.75; unverified, a curfew alone or a non-legal 0.7 is not", () => {
    const law = {
      multiplier: 0.75,
      opportunityType: "constrained-by-law",
      rule: "law",
      verdict: "Constrained by law (cap, curfew or slots): not a terminal play",
    };
    expect(scoreAirport({ ...C, facts: { slot: true } })).toMatchObject(law);
    expect(scoreAirport({ ...C, facts: { capUtil: 0.9 } })).toMatchObject(law);
    expect(scoreAirport({ ...C, facts: { slot: true }, unverified: ["slot"] })).toMatchObject({
      multiplier: 1,
      opportunityType: "terminal",
      reported: ["slot_controlled"],
    });
    expect(scoreAirport({ ...C, facts: { curfew: true } })).toMatchObject({ multiplier: 0.9, opportunityType: "terminal" });
    expect(scoreAirport({ ...C, facts: { projectYear: 2025 } })).toMatchObject({ multiplier: 0.7, rule: "recent_project" });
    // airside wins over slots when both apply
    expect(scoreAirport({ ...C, hub: "L", nasPerArr: 11, arrDelayPct: 0.349, facts: { slot: true } })).toMatchObject({
      rule: "airside",
      opportunityType: "airside",
    });
  });
  it("T18 over 95% of the cap: cap_binds, 0.3825", () => {
    const r = scoreAirport(sna(0.96));
    expect(r.flags).toContain("cap_binds");
    expect(r.multiplier).toBeCloseTo(0.3825, 6);
  });
  it("T19 SFO-like: airside_delay x0.7, airside; boundaries; small hubs never flag", () => {
    const sfo = (nasPerArr: number, hub: "L" | "S" = "L"): AirportMetrics => ({ ...C, hub, nasPerArr, arrDelayPct: 0.349 });
    const r = scoreAirport(sfo(11));
    expect([r.flags.includes("airside_delay"), r.multiplier, r.opportunityType]).toEqual([true, 0.7, "airside"]);
    expect(scoreAirport({ ...C, hub: "L", nasPerArr: 6.0, arrDelayPct: 0.25 }).flags).toContain("airside_delay");
    expect(scoreAirport(sfo(5.9)).flags).not.toContain("airside_delay");
    expect(scoreAirport(sfo(11, "S")).flags).not.toContain("airside_delay");
  });
  it("T20 temporary event: the airside test must also hold outside it, or the flag is shown as airside_event with factor 1", () => {
    const sfo = (outside: Partial<AirportMetrics>): AirportMetrics => ({ ...C, hub: "L", nasPerArr: 11, arrDelayPct: 0.349, ...outside });
    // SFO: 24.64% late outside the closure, under 25%
    expect(scoreAirport(sfo({ monthsOutsideEvent: 6, nasPerArrOutsideEvent: 7.14, arrDelayPctOutsideEvent: 0.2464 }))).toMatchObject({
      flags: ["airside_event"],
      multiplier: 1,
      opportunityType: "terminal",
    });
    // still met outside the event: the flag applies as usual
    expect(scoreAirport(sfo({ monthsOutsideEvent: 6, nasPerArrOutsideEvent: 7.14, arrDelayPctOutsideEvent: 0.26 }))).toMatchObject({
      flags: ["airside_delay"],
      multiplier: 0.7,
      rule: "airside",
    });
    // no delay problem in the full window: an event changes nothing
    expect(
      scoreAirport({ ...sfo({ monthsOutsideEvent: 6, nasPerArrOutsideEvent: 1, arrDelayPctOutsideEvent: 0.1 }), nasPerArr: 2 }).flags,
    ).toEqual([]);
    // the event covers the whole window: no month shows a lasting limit, so the flag is shown, not applied
    expect(scoreAirport(sfo({ monthsOutsideEvent: 0 }))).toMatchObject({ flags: ["airside_event"], multiplier: 1 });
    // one of the two outside figures missing: the test cannot pass on half the evidence
    expect(scoreAirport(sfo({ monthsOutsideEvent: 6, arrDelayPctOutsideEvent: 0.4 })).flags).toEqual(["airside_event"]);
    expect(scoreAirport(sfo({ monthsOutsideEvent: 6, nasPerArrOutsideEvent: 9 })).flags).toEqual(["airside_event"]);
    // no event known: outside figures are not read at all
    expect(scoreAirport(sfo({ nasPerArrOutsideEvent: 1, arrDelayPctOutsideEvent: 0.1 })).flags).toEqual(["airside_delay"]);
    // the one test both the scorer and the tools' caveat use: both thresholds, missing fails
    expect([
      passesAirside(6, 0.25),
      passesAirside(5.99, 0.25),
      passesAirside(6, 0.2499),
      passesAirside(undefined, 0.5),
      passesAirside(9, undefined),
    ]).toEqual([true, false, false, false, false]);
  });
  it("T21 carrier concentration is a flag only: the share is already in the base (carrier mix), so the multiplier stays 1", () => {
    const r = scoreAirport({ ...C, topShare: 0.7 });
    expect([r.flags, r.multiplier, r.score]).toEqual([["carrier_concentration"], 1, scoreAirport(C).score]);
  });
  it("T22 cut-offs are a parameter: another multiplier or verdict limit changes the result, the default does not", () => {
    const sfo: AirportMetrics = { ...C, hub: "L", nasPerArr: 11, arrDelayPct: 0.349 };
    expect(scoreAirport(sfo, undefined, undefined, CUTOFFS)).toEqual(scoreAirport(sfo));
    expect(scoreAirport(sfo, undefined, undefined, { ...CUTOFFS, x: { ...CUTOFFS.x, airside_delay: 0.84 } }).multiplier).toBe(0.84);
    expect(scoreAirport(sfo, undefined, undefined, { ...CUTOFFS, airside: { ...CUTOFFS.airside, nasMinPerArrival: 12 } }).flags).toEqual(
      [],
    );
    const strict = { ...CUTOFFS, verdict: { ...CUTOFFS.verdict, watch: 99 } };
    expect(scoreAirport(C, undefined, undefined, strict).verdict).toBe("Low priority");
  });
  it("T23 classRanks: place inside the hub class, equal scores share a place, unscored airports have none", () => {
    const res = rankAirports([
      A,
      C,
      E,
      { ...C, iata: "C2" },
      { ...E, iata: "L1", hub: "L" },
      { ...without(C, "cagr19", "cagr2y", "tafCagr", "loadFactor", "upgauge", "peakRatio"), iata: "X" },
    ]);
    const r = classRanks(res);
    expect(r.get("E")).toEqual({ classRank: 1, classSize: 4 });
    expect([r.get("C"), r.get("C2")]).toEqual([
      { classRank: 2, classSize: 4 },
      { classRank: 2, classSize: 4 },
    ]);
    expect(r.get("A")).toEqual({ classRank: 4, classSize: 4 });
    expect(r.get("L1")).toEqual({ classRank: 1, classSize: 1 });
    expect(r.has("X")).toBe(false);
  });
});
