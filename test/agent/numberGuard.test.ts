import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nodeStore } from "../../src/cli/nodeStore.js";
import { AuditLog } from "../../src/core/index.js";
import { getDelayStats } from "../../src/core/tools/airportTools.js";
import { checkAnswer, collectNumbers, dataOnly } from "../../src/core/agent/numberGuard.js";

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

describe("number guard: units, years and prose fields", () => {
  it("dataOnly drops assumptions and sources but keeps notes (facts the tool returned)", () => {
    const text = dataOnly({ rows: [{ flights: 1234 }], assumptions: ["cap of 4500"], sources: [{ source: "T-100 2025", url: "https://x/9999" }], notes: ["cap 12.5M passengers"] });
    expect([...collectNumbers([text])].sort((a, b) => a - b)).toEqual([12.5, 1234, 12_500_000]);
  });

  it("years 1990-2040 are skipped; a year-like count outside that range is checked", () => {
    expect(unverified("traffic is below 2019 levels")).toEqual([]);
    expect(unverified("LAX handled 2050 flights")).toEqual(["2050"]);
  });

  it("a number glued to a unit is checked: 45min, 30k, 1.5x, $12m", () => {
    expect(unverified("about 45min per flight")).toEqual(["45min"]);
    expect(unverified("30k passengers")).toEqual(["30k"]);
    expect(unverified("1.5x the level")).toEqual(["1.5x"]);
    expect(unverified("roughly $12m a year")).toEqual(["12m"]);
  });

  it("units are case-insensitive and still derivable from the data", () => {
    expect(unverified("BOS handled 5.6m boardings and 36k departures.")).toEqual([]);
  });

  it("a year is skipped only next to a year word; a far-away year is a number", () => {
    expect(unverified("In 2025 and since 1999, from Oct 2025 to Sep 2026; ב-2025")).toEqual([]);
    expect(unverified("BOS handled 2050 flights")).toEqual(["2050"]);
  });

  it("accepts the scale words of the tools: T-100, a score out of 100, 15 minutes late, 2025-2026", () => {
    expect(unverified("T-100 data: a score out of 100, flights 15 minutes late, Oct 2025-2026.")).toEqual([]);
  });

  // The four wrong claims from the review, after a get_delay_stats call on LAX and SNA (real data).
  const data = nodeStore(join(import.meta.dirname, "../../data/serving.sqlite"));
  it("catches invented delay numbers after get_delay_stats LAX/SNA", async () => {
    const input = getDelayStats.schema.parse({ airports: ["LAX", "SNA"] });
    const out = (await getDelayStats.run(input, { data, audit: new AuditLog() })) as Record<string, unknown>;
    const { full: _full, ...forModel } = out;
    const seen = collectNumbers([dataOnly(forModel), JSON.stringify(input)]);
    const bad = (a: string) => checkAnswer(a, seen).ok;
    expect(bad("about 45min per flight and 30k passengers, 1.5x the SNA level, roughly $12m a year")).toBe(false);
    expect(bad("100% of SNA flights were late")).toBe(false);
    expect(bad("15% of LAX flights were cancelled")).toBe(false);
    expect(bad("LAX handled 2050 flights")).toBe(false);
  });
});
