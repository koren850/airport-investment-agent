import { describe, expect, it } from "vitest";
import { detectLang, fixedReply, spokenSummary } from "../../src/core/lang.js";

describe("detectLang", () => {
  it.each([
    "כמה נוסעים עלו בבוסטון ב-2025",
    "תן לי איש קשר בשדה התעופה של לונדון",
    "SFO ומה לגבי LAX",
    "השווה בין LAX ל-SNA",
    "מה העומס ב-JFK?",
    "איזה שדה תעופה כדאי להרחיב",
    "למה לא בוסטון",
  ])("Hebrew: %s", (text) => expect(detectLang(text)).toBe("he"));

  it.each([
    "How many passengers boarded in Boston in 2025?",
    "Compare LA and Santa Ana congestion",
    "SFO",
    "",
    "12345 ?!",
    "Best airport for long-haul growth, אה",
    "What does שלום mean for LAX delays and growth in 2025",
  ])("English or other: %s", (text) => expect(detectLang(text)).toBe("en"));
});

describe("fixedReply", () => {
  it("has the same replies in both languages, and the Hebrew one is Hebrew", () => {
    for (const kind of [
      "dataMode",
      "outOfScope",
      "noPeople",
      "notFound",
      "error",
      "noModel",
      "noModelData",
      "stepLimit",
      "unverified",
    ] as const) {
      expect(detectLang(fixedReply(kind, "he"))).toBe("he");
      expect(detectLang(fixedReply(kind, "en"))).toBe("en");
    }
  });
});

describe("spokenSummary", () => {
  it("takes the first paragraph and drops markdown", () => {
    expect(spokenSummary("**BOS** is *large*.\n\nSecond paragraph.\n| a | b |")).toBe("BOS is large.");
  });

  it("cuts a long paragraph at a sentence end", () => {
    const text = `${"First sentence is fairly long. ".repeat(6)}Tail without end`;
    const out = spokenSummary(text, 100);
    expect(out.length).toBeLessThanOrEqual(100);
    expect(out.endsWith(".")).toBe(true);
  });

  it("cuts at a word with an ellipsis when there is no sentence end", () => {
    const out = spokenSummary("word ".repeat(100), 50);
    expect(out.endsWith("…")).toBe(true);
    expect(out.length).toBeLessThanOrEqual(51);
  });

  it("works on Hebrew", () => {
    expect(spokenSummary("בבוסטון עלו 5.6 מיליון נוסעים.\n\nפירוט נוסף")).toBe("בבוסטון עלו 5.6 מיליון נוסעים.");
  });
});
