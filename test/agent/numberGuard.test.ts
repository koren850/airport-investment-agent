import { describe, expect, it } from "vitest";
import { checkAnswer, collectNumbers } from "../../src/core/agent/numberGuard.js";

const tool = JSON.stringify({ iata: "BOS", enpl_2025: 5612088, delay_pct: 20.99, growth: 0.2099, long_haul_pct: 14.3, min_miles: 2500, dep: 36053 });
const known = collectNumbers([tool, JSON.stringify({ threshold_mi: 3000 }), "compare 4 airports with 40% growth"]);
const unverified = (answer: string) => checkAnswer(answer, known).unverified;

describe("number guard", () => {
  it("accepts numbers written exactly as the tool gave them", () => {
    expect(unverified("BOS had 5,612,088 boardings and 36,053 departures.")).toEqual([]);
  });

  it("accepts rounding: 21.0% vs 20.99, 21% vs 20.99, 5.6M vs 5,612,088, 5.6 million", () => {
    expect(unverified("Delays were 21.0% of departures.")).toEqual([]);
    expect(unverified("About 21% were delayed.")).toEqual([]);
    expect(unverified("BOS handled 5.6M boardings.")).toEqual([]);
    expect(unverified("BOS handled 5.6 million boardings.")).toEqual([]);
  });

  it("accepts a percentage when the tool gave a fraction", () => {
    expect(unverified("Growth was 21%.")).toEqual([]);
  });

  it("catches a fabricated number", () => {
    expect(unverified("BOS had 6.1M boardings.")).toEqual(["6.1M"]);
    expect(unverified("Delays were 35.5%.")).toEqual(["35.5%"]);
    expect(unverified("BOS had 5,812,088 boardings.")).toEqual(["5,812,088"]);
  });

  it("does not accept the right digits with the wrong unit", () => {
    expect(unverified("BOS had 5.6B boardings.")).toEqual(["5.6B"]);
  });

  it("ignores years, list numbering, airport and plane codes, small counts", () => {
    expect(unverified("In 2025 the top 3 were:\n1. BOS\n2) SFO\n3. LAX. B6 flies an A320 on 12 routes.")).toEqual([]);
    expect(unverified("B6 flies on 17 routes.")).toEqual(["17"]);
  });

  it("allows numbers the user typed and the thresholds the tools were called with", () => {
    expect(unverified("With 40% growth and a 3,000 mi cut-off, BOS still ranks.")).toEqual([]);
  });

  it("works inside Hebrew text", () => {
    expect(unverified("בבוסטון עלו 5,612,088 נוסעים ב-2025, ו-21.0% מההמראות התעכבו.")).toEqual([]);
    expect(unverified("בבוסטון עלו 7,300,000 נוסעים ב-2025.")).toEqual(["7,300,000"]);
    expect(unverified("כ-5.6 מיליון נוסעים")).toEqual([]);
  });

  it("an answer with no digits is fine", () => {
    expect(checkAnswer("The data does not show the cause.", new Set()).ok).toBe(true);
  });
});
