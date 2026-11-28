import { describe, expect, it } from "vitest";
import { CUTOFFS } from "../../src/core/scoring/config.js";
import { delayPairs } from "../../src/core/scoring/congestion.js";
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

describe("percentile (mid-rank, DESIGN 4.2)", () => {
  it("a value in the middle is 50", () => expect(percentile(30, P)).toBe(50));
  it("top is 90 and bottom is 10", () => {
    expect(percentile(50, P)).toBe(90);
    expect(percentile(10, P)).toBe(10);
  });
  it("inverted: the lowest value scores 90", () => expect(percentile(10, P, true)).toBe(90));
  it("a value between two peers", () => expect(percentile(35, P)).toBe(60));
  it("all equal is 50", () => expect(percentile(20, [20, 20, 20, 20, 20])).toBe(50));
  it("fewer than 5 peers, or no value, is undefined", () => {
    expect(percentile(30, [10, 20, 30, 40])).toBeUndefined();
    expect(percentile(undefined, P)).toBeUndefined();
  });
});

describe("scoreAirport: score, confidence, range (DESIGN 4.1, 4.4)", () => {
  it("best of five: all parts 90, base 86.5, score 87, Strong", () => {
    const r = scoreAirport(E);
    expect(Object.values(r.subs)).toEqual([90, 90, 90, 90]);
    expect(r.base).toBeCloseTo(86.5, 6);
    expect([r.score, r.confidence, r.verdict]).toEqual([87, 1, "Strong candidate"]);
  });
  it("middle of five: base 50.5, score 51, Watchlist", () => {
    const r = scoreAirport(C);
    expect(r.base).toBeCloseTo(50.5, 6);
    expect([r.score, r.verdict]).toEqual([51, "Watchlist"]);
  });
  it("worst of five: base 14.5, score 15, Low priority", () => {
    const r = scoreAirport(A);
    expect(r.base).toBeCloseTo(14.5, 6);
    expect([r.score, r.verdict]).toEqual([15, "Low priority"]);
  });
  it("pressure missing: score 51, confidence 0.67, range 43-58", () => {
    const r = scoreAirport(without(C, "loadFactor", "upgauge", "peakRatio"));
    expect(r.base).toBeCloseTo(35.5 / 0.7, 6);
    expect(r.score).toBe(51);
    expect(r.confidence).toBeCloseTo(0.6 / 0.9, 6);
    expect([r.low, r.high]).toEqual([43, 58]);
  });
  it("all growth inputs missing gives 0.67, never NaN", () => {
    const r = scoreAirport(without(C, "cagr19", "cagr2y", "tafCagr"));
    expect(Number.isFinite(r.confidence)).toBe(true);
    expect(r.confidence).toBeCloseTo(0.6 / 0.9, 6);
  });
  it("no data at all is confidence 0 and no score", () => {
    const r = scoreAirport({ ...C, pct: {} });
    expect([r.confidence, r.score, r.verdict, r.opportunityType]).toEqual([0, null, "Insufficient data - not ranked", "insufficient"]);
  });
  it("only boardings present: confidence 0.17, no score", () => {
    const r = scoreAirport({ ...C, pct: { enpl: 50 } });
    expect(r.confidence).toBeCloseTo(0.15 / 0.9, 6);
    expect(r.score).toBeNull();
  });
});

describe("scoreAirport: weights", () => {
  const none = { growth: 0, pressure: 0, scale: 0, mix: 0, size: 0 };
  it("with no part weight above 0 nothing is measured: not ranked, confidence 0, never NaN and never the default weights", () => {
    for (const weights of [none, { ...none, size: 1 }]) {
      const r = scoreAirport(E, { weights });
      expect([r.score, r.confidence, r.rule, r.low, r.high]).toEqual([null, 0, "insufficient_data", undefined, undefined]);
      expect(Number.isFinite(r.base)).toBe(true);
    }
  });
  it("a negative or non-numeric weight is an error", () => {
    expect(() => scoreAirport(E, { weights: { ...none, growth: 1, mix: -0.1 } })).toThrow(/weight mix must be 0 or more/);
    expect(() => scoreAirport(E, { weights: { ...none, growth: NaN } })).toThrow(RangeError);
    expect(() => rankAirports([E], { weights: { ...none, size: -1 } })).toThrow(RangeError);
  });
});

describe("constraints and verdict text (DESIGN 4.3, 4.5)", () => {
  const sna = (capUtil: number): AirportMetrics => ({ ...C, hub: "M", maxRunwayFt: 5700, facts: { capUtil, curfew: true } });
  it("SNA-like: cap_near + curfew + short runway = 0.574, constrained by law", () => {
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
    expect(scoreAirport({ ...C, hub: "L", nasPerArr: 11, arrDelayRate: 0.349, facts: { slot: true } })).toMatchObject({
      rule: "airside",
      opportunityType: "airside",
    });
  });
  it("over 95% of the cap: cap_binds, 0.3825", () => {
    const r = scoreAirport(sna(0.96));
    expect(r.flags).toContain("cap_binds");
    expect(r.multiplier).toBeCloseTo(0.3825, 6);
  });
  it("SFO-like: airside_delay x0.7, airside; boundaries; small hubs never flag", () => {
    const sfo = (nasPerArr: number, hub: "L" | "S" = "L"): AirportMetrics => ({ ...C, hub, nasPerArr, arrDelayRate: 0.349 });
    const r = scoreAirport(sfo(11));
    expect([r.flags.includes("airside_delay"), r.multiplier, r.opportunityType]).toEqual([true, 0.7, "airside"]);
    expect(scoreAirport({ ...C, hub: "L", nasPerArr: 6.0, arrDelayRate: 0.25 }).flags).toContain("airside_delay");
    expect(scoreAirport(sfo(5.9)).flags).not.toContain("airside_delay");
    expect(scoreAirport(sfo(11, "S")).flags).not.toContain("airside_delay");
  });
  it("temporary event: the airside test must also hold outside it, or the flag is shown as airside_event with factor 1", () => {
    const sfo = (outside: Partial<AirportMetrics>): AirportMetrics => ({ ...C, hub: "L", nasPerArr: 11, arrDelayRate: 0.349, ...outside });
    // SFO: 24.64% late outside the closure, under 25%
    expect(scoreAirport(sfo({ monthsOutsideEvent: 6, nasPerArrOutsideEvent: 7.14, arrDelayRateOutsideEvent: 0.2464 }))).toMatchObject({
      flags: ["airside_event"],
      multiplier: 1,
      opportunityType: "terminal",
    });
    // still met outside the event: the flag applies as usual
    expect(scoreAirport(sfo({ monthsOutsideEvent: 6, nasPerArrOutsideEvent: 7.14, arrDelayRateOutsideEvent: 0.26 }))).toMatchObject({
      flags: ["airside_delay"],
      multiplier: 0.7,
      rule: "airside",
    });
    // no delay problem in the full window: an event changes nothing
    expect(
      scoreAirport({ ...sfo({ monthsOutsideEvent: 6, nasPerArrOutsideEvent: 1, arrDelayRateOutsideEvent: 0.1 }), nasPerArr: 2 }).flags,
    ).toEqual([]);
    // the event covers the whole window: no month shows a lasting limit, so the flag is shown, not applied
    expect(scoreAirport(sfo({ monthsOutsideEvent: 0 }))).toMatchObject({ flags: ["airside_event"], multiplier: 1 });
    // one of the two outside figures missing: the test cannot pass on half the evidence
    expect(scoreAirport(sfo({ monthsOutsideEvent: 6, arrDelayRateOutsideEvent: 0.4 })).flags).toEqual(["airside_event"]);
    expect(scoreAirport(sfo({ monthsOutsideEvent: 6, nasPerArrOutsideEvent: 9 })).flags).toEqual(["airside_event"]);
    // no event known: outside figures are not read at all
    expect(scoreAirport(sfo({ nasPerArrOutsideEvent: 1, arrDelayRateOutsideEvent: 0.1 })).flags).toEqual(["airside_delay"]);
    // the one test both the scorer and the tools' caveat use: both thresholds, missing fails
    expect([
      passesAirside(6, 0.25),
      passesAirside(5.99, 0.25),
      passesAirside(6, 0.2499),
      passesAirside(undefined, 0.5),
      passesAirside(9, undefined),
    ]).toEqual([true, false, false, false, false]);
  });
  it("a project year in the future is not a recent project: nothing has opened yet", () => {
    const project = (projectYear: number, now = 2026) => scoreAirport({ ...C, facts: { projectYear } }, { now }).flags;
    expect(project(2026)).toEqual(["recent_project"]);
    expect(project(2023)).toEqual(["recent_project"]); // 3 years back still counts
    expect(project(2022)).toEqual([]);
    expect(project(2027)).toEqual([]);
    expect(project(2027, 2027)).toEqual(["recent_project"]);
  });
  it("cap_near is reported only when every fact that raised it is unverified", () => {
    const near = (facts: AirportMetrics["facts"], unverified: AirportMetrics["unverified"]) => {
      const r = scoreAirport({ ...C, facts, unverified });
      return [r.flags, r.reported, r.multiplier];
    };
    // raised by the verified traffic figure: an unverified gate fact that did not raise it changes nothing
    expect(near({ capUtil: 0.9, gateCap: false }, ["gateCap"])).toEqual([["cap_near"], [], 0.75]);
    // raised by the verified gate cap: an unverified traffic figure under the threshold changes nothing
    expect(near({ capUtil: 0.5, gateCap: true }, ["capUtil"])).toEqual([["cap_near"], [], 0.75]);
    // raised by both, one of them verified: it applies
    expect(near({ capUtil: 0.9, gateCap: true }, ["gateCap"])).toEqual([["cap_near"], [], 0.75]);
    // raised only by unverified facts: reported, factor 1
    expect(near({ capUtil: 0.9 }, ["capUtil"])).toEqual([["cap_near"], ["cap_near"], 1]);
    expect(near({ capUtil: 0.9, gateCap: true }, ["capUtil", "gateCap"])).toEqual([["cap_near"], ["cap_near"], 1]);
  });
  it("carrier concentration is a flag only: the share is already in the base (carrier mix), so the multiplier stays 1", () => {
    const r = scoreAirport({ ...C, topShare: 0.7 });
    expect([r.flags, r.multiplier, r.score]).toEqual([["carrier_concentration"], 1, scoreAirport(C).score]);
  });
  it("cut-offs are a parameter: another multiplier or verdict limit changes the result, the default does not", () => {
    const sfo: AirportMetrics = { ...C, hub: "L", nasPerArr: 11, arrDelayRate: 0.349 };
    expect(scoreAirport(sfo, { cutoffs: CUTOFFS })).toEqual(scoreAirport(sfo));
    expect(scoreAirport(sfo, { cutoffs: { ...CUTOFFS, x: { ...CUTOFFS.x, airside_delay: 0.84 } } }).multiplier).toBe(0.84);
    expect(scoreAirport(sfo, { cutoffs: { ...CUTOFFS, airside: { ...CUTOFFS.airside, nasMinPerArrival: 12 } } }).flags).toEqual([]);
    const strict = { ...CUTOFFS, verdict: { ...CUTOFFS.verdict, watch: 99 } };
    expect(scoreAirport(C, { cutoffs: strict }).verdict).toBe("Low priority");
  });
  it("classRanks: place inside the hub class, equal scores share a place, unscored airports have none", () => {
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

describe("delayPairs: the gap between two airports, with the tie rule", () => {
  const stat = (airport: string, dep: number | undefined, arr: number | undefined, index: number | null) => {
    const side = (del15Pct?: number) =>
      del15Pct === undefined
        ? undefined
        : { flights: 1000, cancelPct: 1, del15Pct, avgDelayMin: null, avgTaxiMin: null, nasMinPerFlight: null };
    return { airport, window: "w", months: 12, dep: side(dep), arr: side(arr), congestion: { index } };
  };

  it("under the threshold is a tie with no higher airport; at the threshold it is a gap, and the higher airport is named", () => {
    const [pair] = delayPairs([stat("AAA", 20.0, 25.5, 60), stat("BBB", 20.49, 25.0, 60)], 0.5);
    expect(pair).toEqual({
      airports: ["AAA", "BBB"],
      departuresLate: { pointsApart: 0.49, tie: true, higher: null },
      arrivalsLate: { pointsApart: 0.5, tie: false, higher: "AAA" },
      congestionIndex: { pointsApart: 0, tie: true, higher: null },
    });
  });

  it("the gap is rounded to 2 decimals, never a float tail; the second airport can be the higher one", () => {
    const [pair] = delayPairs([stat("AAA", 20.1, 0.1, 49), stat("BBB", 20.4, 0.3, 50)], 0.5);
    expect(pair!.departuresLate).toEqual({ pointsApart: 0.3, tie: true, higher: null });
    expect(pair!.arrivalsLate!.pointsApart).toBe(0.2);
    expect(pair!.congestionIndex).toEqual({ pointsApart: 1, tie: false, higher: "BBB" });
  });

  it("a measure one airport lacks has no gap; every two airports are one pair, and an airport is never paired with itself", () => {
    const [pair] = delayPairs([stat("AAA", 20, undefined, null), stat("BBB", 21, 30, 50)], 0.5);
    expect(pair).toEqual({ airports: ["AAA", "BBB"], departuresLate: { pointsApart: 1, tie: false, higher: "BBB" } });
    const four = [stat("AAA", 1, 1, 1), stat("BBB", 2, 2, 2), stat("AAA", 1, 1, 1), stat("CCC", 3, 3, 3)];
    expect(delayPairs(four, 0.5).map((p) => p.airports.join("-"))).toEqual(["AAA-BBB", "AAA-CCC", "BBB-AAA", "BBB-CCC", "AAA-CCC"]);
  });
});
