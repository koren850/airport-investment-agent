import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nodeStore } from "../../src/cli/nodeStore.js";
import { getDelayStats } from "../../src/core/tools/airportTools.js";
import { checkAnswer, collectNumbers, collectUrls, dataOnly } from "../../src/core/agent/numberGuard.js";

const tool = JSON.stringify({
  iata: "BOS",
  enpl_2025: 5612088,
  delay_pct: 20.99,
  growth: 0.2099,
  long_haul_pct: 14.3,
  min_miles: 2500,
  dep: 36053,
});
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

describe("number guard: suffixes, years and prose fields", () => {
  it("flag labels are wording, not data: a number inside one never verifies an answer", () => {
    const known = collectNumbers(
      dataOnly({ rows: [{ iata: "SJC", flags: ["one airline has more than 60% of seats"], reported: ["under 6,000 ft"] }] }),
    );
    expect(checkAnswer("SJC has a 60% load factor.", known)).toMatchObject({ ok: false, unverified: ["60%"] });
    expect(checkAnswer("The runway is 6,000 ft.", known).ok).toBe(false);
  });

  it("dataOnly gives one entry per value, drops assumptions and sources, keeps notes (facts the tool returned)", () => {
    const values = dataOnly({
      rows: [{ flights: 1234 }],
      assumptions: ["cap of 4500"],
      sources: [{ source: "T-100 2025", url: "https://x/9999" }],
      notes: ["cap 12.5M passengers"],
    });
    expect(values).toEqual(["1234", "cap 12.5M passengers"]);
    expect([...collectNumbers(values)].sort((a, b) => a - b)).toEqual([12.5, 1234, 12_500_000]);
  });

  it("a scale suffix cannot reach into the next field", () => {
    expect([...collectNumbers(["7", "M"])]).toEqual([7]); // not 7,000,000
  });

  it("any glued letters are a plain number that is still checked: mins, pax, ft, hrs, mi", () => {
    for (const w of ["45mins", "800pax", "750ft", "30hrs", "900mi"]) expect(unverified(`about ${w}`), w).toEqual([w]);
  });

  it("a number glued to a unit is checked: 45min, 30k, 1.5x, $12m", () => {
    expect(unverified("about 45min per flight")).toEqual(["45min"]);
    expect(unverified("30k passengers")).toEqual(["30k"]);
    expect(unverified("1.5x the level")).toEqual(["1.5x"]);
    expect(unverified("roughly $12m a year")).toEqual(["12m"]);
  });

  it("units are case-insensitive and still derivable from the data (m, mn, bn)", () => {
    expect(unverified("BOS handled 5.6m boardings and 36k departures.")).toEqual([]);
    expect(unverified("BOS handled 5.6mn boardings.")).toEqual([]);
    expect(checkAnswer("a 2.5bn project", new Set([2_500_000_000])).ok).toBe(true);
  });

  it("codes are not numbers: A320, B6, T-100", () => {
    expect(unverified("T-100 data on an A320 of B6")).toEqual([]);
  });

  it("the tolerance is half a unit of the last digit written", () => {
    expect(unverified("Delays were 21.0% of departures.")).toEqual([]); // 20.99
    expect(unverified("Delays were 21.1% of departures.")).toEqual(["21.1%"]);
    expect(unverified("Delays were 22% of departures.")).toEqual(["22%"]);
  });

  it("years are ordinary numbers: the years the tools use pass, any other must come from a tool", () => {
    expect(unverified("In 2025, 2024 and since 2019, traffic is below 2019 levels; to 2035.")).toEqual([]);
    expect(unverified("In 2021 traffic recovered")).toEqual(["2021"]);
    expect(unverified("BOS handled 2050 flights")).toEqual(["2050"]);
    expect(checkAnswer("BOS handled 2021 flights", new Set([2021])).ok).toBe(true); // a year in the tool data
  });

  it("a decade loses its s and is then an ordinary number", () => {
    expect(unverified("growth in the 2020s")).toEqual(["2020"]);
  });

  it("a real code is skipped; a quantity with a prefix is checked: near-90%, sub-80%, record-6,000,000, USD45m", () => {
    expect(unverified("an A320 of B6 on T-100")).toEqual([]);
    expect(unverified("near-90% full")).toEqual(["90%"]);
    expect(unverified("sub-80% on time")).toEqual(["80%"]);
    expect(unverified("a record-6,000,000 year")).toEqual(["6,000,000"]);
    expect(unverified("a USD45m project")).toEqual(["45m"]);
  });

  it("percent, pct and אחוז are the % suffix", () => {
    expect(unverified("21 percent were late and 21.0 pct too")).toEqual([]);
    expect(unverified("35.5 percent were late")).toEqual(["35.5 percent"]);
    expect(unverified("35.5אחוז")).toEqual(["35.5אחוז"]);
  });

  it("a rounded whole number gets the tolerance of its trailing zeros", () => {
    expect(unverified("about 5,600,000 boardings")).toEqual([]);
    expect(unverified("about 5,700,000 boardings")).toEqual(["5,700,000"]);
    expect(unverified("about 36,000 departures")).toEqual([]);
  });

  it("ordinals are checked: 99th is blocked, 90th passes for 89.84, 3rd is a small count", () => {
    const seen = new Set([89.84]);
    expect(checkAnswer("a 99th percentile airport", seen).unverified).toEqual(["99"]);
    expect(checkAnswer("the 90th percentile", seen).ok).toBe(true);
    expect(checkAnswer("the 3rd airport", seen).ok).toBe(true);
  });

  it("a fraction is read as a percent only below 1.5: 0.97 passes as 97%, 20 does not pass as 2000%", () => {
    expect(checkAnswer("97% were fine", new Set([0.97])).ok).toBe(true);
    expect(checkAnswer("2000% growth", new Set([20])).ok).toBe(false);
  });

  it("list numbering may be followed by bold: 13. **WST**", () => {
    expect(unverified("13. **WST** is small")).toEqual([]);
  });

  it("list numbering is skipped only for 1-30 followed by a letter", () => {
    expect(unverified("1. BOS\n2) SFO\n30. LAX")).toEqual([]);
    expect(unverified("31. BOS")).toEqual(["31"]);
    expect(unverified("5.6 million is a lot")).toEqual([]);
  });

  it("reference numbers pass as plain numbers, but 100% and 15% still need a tool number", () => {
    expect(unverified("a score out of 100 for flights 15 minutes late, 85 full, 2,000 or 3,000 miles")).toEqual([]);
    expect(unverified("100% of flights were late")).toEqual(["100%"]);
    expect(unverified("15% were cancelled")).toEqual(["15%"]);
  });

  it("links: http(s) in any case and bare www. hosts; the link stops at ) ] > quotes and whitespace", () => {
    const seen = collectNumbers([
      "see HTTPS://Example.org/2026/01/22/x-77 and (www.example.org/news/88) then 41 flights",
      'a "http://e.org/55" 66',
    ]);
    expect([77, 22, 88, 55].some((n) => seen.has(n))).toBe(false);
    expect([seen.has(41), seen.has(66)]).toEqual([true, true]);
    expect([...collectUrls({ sources: [{ url: "https://e.org/a/2026." }], note: "(www.e.org/b/43), ok" })]).toEqual([
      "https://e.org/a/2026",
      "www.e.org/b/43",
    ]);
  });

  it("a link in the answer is skipped only when the tool results gave that exact link", () => {
    const urls = collectUrls({ sources: [{ url: "https://www.ocair.com/news/2026/01/22/statistics-december-2025" }] });
    const check = (a: string) => checkAnswer(a, known, urls).unverified;
    expect(check("Source: https://www.ocair.com/news/2026/01/22/statistics-december-2025.")).toEqual([]);
    expect(check("Source (https://www.ocair.com/news/2026/01/22/statistics-december-2025), 35.5% late")).toEqual(["35.5%"]);
    // not the same link: checked digit by digit, as before
    expect(check("Source: https://www.ocair.com/news/2026/01/23/statistics-december-2025")).toEqual(["23"]);
    expect(check("see https://x.com/43%")).toEqual(["43%"]);
    expect(checkAnswer("see https://x.com/43%", known).unverified).toEqual(["43%"]); // no known links at all
  });

  it("markdown around a known link does not hide it: **link**, `link`, _link_, ~~link~~", () => {
    const u = "https://e.org/data/1987_present.zip";
    const urls = collectUrls({ sources: [{ url: u }] });
    for (const a of [`**${u}**`, `\`${u}\``, `_${u}_`, `~~${u}~~`, `(${u}).`, `[src](${u})`])
      expect(checkAnswer(a, known, urls).unverified, a).toEqual([]);
    expect(checkAnswer(`**${u.replace("1987", "1988")}**`, known, urls).unverified).toEqual(["1988"]);
    expect([...collectUrls("see **https://e.org/a_b** and `www.e.org/c`")]).toEqual(["https://e.org/a_b", "www.e.org/c"]);
  });

  it("fullwidth digits fold to ASCII; Arabic-Indic and Devanagari digits fail closed (flagged as written)", () => {
    expect(unverified("Delays were ３５.５%.")).toEqual(["35.5%"]);
    expect(unverified("Delays were ２１.０% of departures.")).toEqual([]);
    expect(unverified("Delays were ٣٥٫٥٪.")).toEqual(["٣٥٫٥٪"]);
    expect(unverified("٢١٫٠٪")).toEqual(["٢١٫٠٪"]); // even when the value would be known
    expect(unverified("BOS had ٥٬٦١٢٬٠٨٨ boardings.")).toEqual(["٥٬٦١٢٬٠٨٨"]);
    expect(unverified("Delays were ۳۵.۵%.")).toEqual(["۳۵.۵%"]); // Extended Arabic-Indic (Persian)
    expect(unverified("BOS had ७,३००,००० boardings.")).toEqual(["७,३००,०००"]);
  });

  it("fullwidth digits in the user's message or the tool data are known numbers; other scripts are not; links are compared after folding", () => {
    const seen = collectNumbers(["compare with ٣٥٫٥٪ and ４３ flights", JSON.stringify({ n: "७७" })]);
    expect([seen.has(35.5), seen.has(43), seen.has(77)]).toEqual([false, true, false]);
    expect(checkAnswer("43 flights", seen).unverified).toEqual([]);
    expect(checkAnswer("٣٥٫٥٪", seen).ok).toBe(false);
    const urls = collectUrls({ sources: [{ url: "https://e.org/data/１９８７.zip" }] });
    expect([...urls]).toEqual(["https://e.org/data/1987.zip"]);
    expect(checkAnswer("https://e.org/data/1987.zip and https://e.org/data/１９８７.zip", known, urls).unverified).toEqual([]);
  });

  it("superscripts, fractions and circled numbers do not glue onto the digits next to them", () => {
    expect(unverified("a rate of 21¹, see the note; 21%¹ of departures")).toEqual([]); // 21 (20.99 rounded) and a footnote 1, not 211
    expect(unverified("about 3½ hours")).toEqual([]); // 3, 1, 2: small counts
    expect(unverified("10² routes")).toEqual([]); // 10 and 2, not 102
    expect(unverified("airport ⑬ on the list")).toEqual(["13"]); // a circled 13 is the number 13, and it is not in the data
    expect(unverified("35⁵% late")).toEqual(["35", "5%"]); // read as 35 and 5%, each checked on its own; neither is in the data
  });

  it("mathematical digits fold (NFKC); NKo digits fail closed", () => {
    expect(unverified("𝟛𝟝.𝟝% and ３５.５%")).toEqual(["35.5%", "35.5%"]);
    expect(unverified("߃߅.߅%")).toEqual(["߃߅.߅%"]);
  });

  it("an exact 1 in the data is not 100%; a real fraction and a real 100 still are", () => {
    const pct = (a: string, ...xs: number[]) => checkAnswer(a, new Set(xs)).ok;
    expect(pct("100% of flights", 1)).toBe(false);
    expect(pct("100% of flights", 100)).toBe(true);
    expect(pct("97% full", 0.97)).toBe(true);
    expect(pct("100% full", 0.999)).toBe(true); // rounds to 100
    expect(pct("confidence 1.00", 1)).toBe(true); // the plain number is still known
  });

  it("digits inside a link in a note are not data", () => {
    const seen = collectNumbers(["11,369,865 passengers (https://example.org/news/2026/01/22/statistics-100-years) against 12.2M"]);
    expect([seen.has(11_369_865), seen.has(12.2), seen.has(22), seen.has(100), seen.has(1)]).toEqual([true, true, false, false, false]);
  });

  // The four wrong claims from the review, after a get_delay_stats call on LAX and SNA (real data).
  const data = nodeStore(join(import.meta.dirname, "../../data/serving.sqlite"));
  it("catches invented delay numbers after get_delay_stats LAX/SNA", async () => {
    const input = getDelayStats.schema.parse({ airports: ["LAX", "SNA"] });
    const out = (await getDelayStats.run(input, { data })) as Record<string, unknown>;
    const { full: _full, ...forModel } = out;
    const seen = collectNumbers([...dataOnly(forModel), ...dataOnly(input)]);
    const bad = (a: string) => checkAnswer(a, seen).ok;
    expect(bad("about 45min per flight and 30k passengers, 1.5x the SNA level, roughly $12m a year")).toBe(false);
    expect(bad("100% of SNA flights were late")).toBe(false);
    expect(bad("15% of LAX flights were cancelled")).toBe(false);
    expect(bad("LAX handled 2050 flights")).toBe(false);
  });
});

describe("suffix and code reading", () => {
  const k = new Set([0.43, 20.99, 5612088, 8_000_000, 2_000_000_000, 12_000]);
  const un = (a: string) => checkAnswer(a, k).unverified;
  it("G1: a space, NBSP or ** between the number and % or a short scale does not skip the suffix", () => {
    expect(un("9 %")).toHaveLength(1);
    expect(un("9\u00a0%")).toHaveLength(1);
    expect(un("**9**%")).toHaveLength(1);
    expect(un("43 %")).toEqual([]);
    expect(un("**43**%")).toEqual([]);
    expect(un("8 M")).toEqual([]);
    expect(un("2 bn")).toEqual([]);
    expect(un("12 k")).toEqual([]);
    expect(un("9 M")).toHaveLength(1);
  });
  it("G2: a code is a capital prefix before 1-4 plain digits; currency, period prefixes, commas and decimals are numbers", () => {
    for (const a of ["USD4,500,000", "USD312.50", "FY2031", "A1,234,567", "LAX-5,612,087"]) expect(un(a), a).toHaveLength(1);
    expect(un("LAX-5,612,088")).toEqual([]);
    expect(un("A320 and B6 and T-100")).toEqual([]);
  });
  it("the Arabic percent sign is a percent sign, glued or spaced", () => {
    expect(checkAnswer("43٪ and 43 ٪", k).unverified).toEqual([]);
    expect(un("9٪")).toHaveLength(1);
  });
  it("spaced short scales: k, mn, bn, MM in any case; M; a spaced B is billions except after gate/concourse/terminal/pier; a bare spaced m is not a scale", () => {
    expect(un("2 BN")).toEqual([]);
    expect(un("12 K")).toEqual([]);
    expect(checkAnswer("8 MM", k).unverified).toEqual([]);
    expect(checkAnswer("8MM", k).unverified).toEqual([]);
    expect(checkAnswer("7 B", new Set([7e9])).unverified).toEqual([]); // spaced B is billions
    expect(checkAnswer("7000 B", new Set([7e9])).unverified).toEqual(["7000 B"]); // and fails closed when that is not in the data
    expect(checkAnswer("Gate 7000 B", new Set([7e9])).unverified).toEqual(["7000"]); // a gate, not billions
    expect(checkAnswer("Concourse 7000 B and pier 7000 b", new Set([7e9])).unverified).toEqual(["7000", "7000"]);
    expect(checkAnswer("2B", new Set([2e9])).unverified).toEqual([]); // glued is billions
    expect(checkAnswer("5100 mm", new Set([5.1e9])).unverified).toEqual(["5100"]); // millimetres
  });
  it("other currency codes are numbers, not codes", () => {
    for (const a of ["ILS1234", "NIS1234", "JPY1234", "CAD1234", "AUD1234", "CHF1234"]) expect(un(a), a).toHaveLength(1);
  });
  it("G3: .5% is 0.5%", () => {
    expect(checkAnswer(".5%", new Set([0.005])).ok).toBe(true);
    expect(checkAnswer(".5%", new Set([5])).ok).toBe(false);
  });
});

describe("prototype keys are not scales", () => {
  it("'constructor' and '__proto__' glued behind a number are plain suffixes", () => {
    expect(checkAnswer("It has 5000 constructor and 7000 __proto__ gates.", new Set()).unverified).toHaveLength(2);
    expect(checkAnswer("It has 5000constructor.", new Set([5000])).ok).toBe(true);
  });
});

describe("requested weights are not evidence (documented limit)", () => {
  // The model asked for growth 0.6; the tool re-normalised and returned 0.46. Only the returned value is known.
  const returned = collectNumbers([JSON.stringify({ weights: { growth: 0.46, pressure: 0.27, scale: 0.13, mix: 0.09, size: 0.05 } })]);
  it("quoting the returned weight as a percentage passes", () => {
    expect(checkAnswer("Growth now carries 46% of the score.", returned).ok).toBe(true);
  });
  it("quoting the value the model sent is blocked", () => {
    expect(checkAnswer("I doubled growth to 0.6.", returned).unverified).toEqual(["0.6"]);
    expect(checkAnswer("Growth now carries 60% of the score.", returned).unverified).toEqual(["60%"]);
  });
});

describe("superscript runs stay one number", () => {
  const k = new Set([35, 20.99, 5, 0.03, 5612088]);
  it("flags a year or percent written all in superscript/subscript digits", () => {
    expect(checkAnswer("²⁰²¹ was the peak", k).unverified).toContain("2021");
    expect(checkAnswer("⁴³% late", k).unverified).toContain("43%");
    expect(checkAnswer("x₄₃ y", k).unverified).toContain("43");
  });
  it("list numbering check stays fast on long blank runs", () => {
    const t0 = Date.now();
    checkAnswer("\n".repeat(200_000) + "1. SFO", k);
    expect(Date.now() - t0).toBeLessThan(2000);
  });
});

describe("the tie threshold in any unit wording (simulation Q7)", () => {
  it("0.5 percent / percentage points / pp / % all pass, because get_delay_stats returns the threshold as data", async () => {
    const data = nodeStore(join(import.meta.dirname, "../../data/serving.sqlite"));
    const { full: _full, ...forModel } = (await getDelayStats.run({ airports: ["ATL", "ORD", "DFW", "DEN"] }, { data })) as Record<
      string,
      unknown
    >;
    const known = collectNumbers(dataOnly(forModel));
    for (const unit of ["percent", "percentage points", "pp", "%", "points"])
      expect(checkAnswer(`No two of these are within 0.5 ${unit} of each other.`, known).unverified).toEqual([]);
    expect(checkAnswer("They are within 0.7 percentage points.", known).unverified).toEqual(["0.7 percent"]);
  });
});

describe("number guard: runway names", () => {
  it("a runway name is not a number: a pair anywhere, a designator or a number where the sentence says runway", () => {
    for (const a of [
      "Runway 28R (One Right) was closed for repaving from April 2026.",
      "Runway 1R is the short one.",
      "The parallel pair 10L/28R takes the arrivals.",
      "Runway 4L-22R was closed.",
      "Runways 01L/19R and 28L are in use.",
      "Runways 28L and 28R are close together.",
      "Arrivals use 28L while the other runway, 28R, is repaved.",
      "Runway 28 is the long one.",
      "runway 10/28 is the crosswind runway.",
      "RWY 36C is closed; so is **28R**.",
      "מסלול 28R סגור.",
      "העבודות במסלול 28 הסתיימו, והטיסות עברו למסלול 10L.",
      "המטוסים הועברו ממסלול 28R.",
    ])
      expect(unverified(a), a).toEqual([]);
  });

  it("no hole: the same digits as a plain number are still checked", () => {
    expect(unverified("Delays were 28.")).toEqual(["28"]);
    expect(unverified("Delays were 28%.")).toEqual(["28%"]);
    expect(unverified("About 28 flights were late.")).toEqual(["28"]);
    expect(unverified("The pair 10/28 was used.")).toEqual(["28"]); // no letter and no "Runway": two numbers (10 is a small count)
  });

  it("no hole: a designator with no runway in its sentence is a number", () => {
    expect(unverified("Delays grew 28R last year.")).toEqual(["28R"]);
    expect(unverified("It carried 30L of fuel.")).toEqual(["30L"]);
    expect(unverified("It was about 28C.")).toEqual(["28C"]);
    expect(unverified("Departures use 28R most of the day.")).toEqual(["28R"]);
    expect(unverified("The runway is long. Delays grew 28R.")).toEqual(["28R"]); // the other sentence does not count
    expect(unverified("The runway is long.\nDelays grew 28R")).toEqual(["28R"]);
    expect(unverified("The runway took 30L of fuel.")).toEqual(["30L"]); // "of": a quantity even next to a runway
  });

  it("no hole: 'Runway N' and then a quantity is a number", () => {
    expect(unverified("Runway 28 flights per hour is the cap.")).toEqual(["28"]);
    expect(unverified("It was closed, runway 30 minutes at a time.")).toEqual(["30"]);
    expect(unverified("That is, per runway 35 departures.")).toEqual(["35"]);
    expect(unverified("That is, per runway 35.")).toEqual(["35"]);
    expect(unverified("Runway 28 of 30 days.")).toEqual(["28", "30"]);
    expect(unverified("Runway 28 and 31 are closed.")).toEqual(["28", "31"]); // a number follows: not guessed
    expect(unverified("Runway 28R 45 times.")).toEqual(["28R", "45"]);
  });

  it("no hole, Hebrew: the same rule with the prefixed forms", () => {
    expect(unverified("מסלול 28 טיסות בשעה.")).toEqual(["28"]);
    expect(unverified("במסלול 28 דקות המתנה.")).toEqual(["28"]);
    expect(unverified("למסלול 30 אחוז מהתנועה.")).toEqual(["30 אחוז"]);
    expect(unverified("העיכובים גדלו ב-28R בשנה שעברה.")).toEqual(["28R"]);
    expect(unverified("לכל מסלול 35.")).toEqual(["35"]);
  });

  it("no hole: a runway shape with a %, a scale, a decimal or more digits is a number", () => {
    expect(unverified("Runway 28% of the time.")).toEqual(["28%"]);
    expect(unverified("Runway 28 % of the time.")).toEqual(["28 %"]);
    expect(unverified("Runway 28 million boardings.")).toEqual(["28 million"]);
    expect(unverified("Runway 28.5 is odd.")).toEqual(["28.5"]);
    expect(unverified("Runway 28,500 is odd.")).toEqual(["28,500"]);
    expect(unverified("Runway 28R% is odd.")).toEqual(["28R"]);
    expect(unverified("A runway share of 128R.")).toEqual(["128R"]);
    expect(unverified("The runway cost $28R.")).toEqual(["28R"]);
    expect(unverified("The runway range is 20-28R.")).toEqual(["20", "28R"]);
  });

  it("only 1 to 36 with a capital L, C or R is a runway", () => {
    expect(unverified("Runway 37R does not exist.")).toEqual(["37R"]);
    expect(unverified("Runway 99 does not exist.")).toEqual(["99"]);
    expect(unverified("The runway took 28r.")).toEqual(["28r"]);
    expect(unverified("The runway took 28X.")).toEqual(["28X"]);
    expect(unverified("The runway took 28Rs.")).toEqual(["28Rs"]);
  });

  it("needs no tool data to pass, and the data side is read as before", () => {
    expect(checkAnswer("Runway 28R was closed.", new Set()).ok).toBe(true);
    expect(checkAnswer("Delays were 28%.", collectNumbers(["closed: 10L/28R"])).unverified).toEqual([]); // known limit, unchanged: a 28 in the data is a 28
  });
});
