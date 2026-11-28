import { describe, expect, it } from "vitest";
import { pickVoice, speechLangOf, speechText } from "../web/src/voice/speech.js";

describe("speechText", () => {
  it("keeps only the first paragraph, without markdown symbols or links", () => {
    const t = speechText("**BOS** scores `72` | see https://example.com/x\n\nSecond paragraph.");
    expect(t).toBe("BOS scores 72 see");
  });
  it("cuts at a sentence end under the limit", () => {
    const long = "Boston is busy. ".repeat(40);
    const t = speechText(long);
    expect(t.length).toBeLessThanOrEqual(300);
    expect(t.endsWith(".")).toBe(true);
  });
  it("is empty for an empty reply", () => expect(speechText("  ")).toBe(""));
  it("keeps Hebrew text", () => expect(speechText("שלום עולם\n\nעוד")).toBe("שלום עולם"));
});

describe("pickVoice", () => {
  const v = (lang: string, name: string, localService = true) => ({ lang, name, localService });
  it("prefers the exact locale", () => expect(pickVoice([v("en-GB", "a"), v("en-US", "b")], "en-US")?.name).toBe("b"));
  it("falls back to the same language", () => expect(pickVoice([v("en-GB", "a"), v("he", "h")], "he-IL")?.name).toBe("h"));
  it("accepts an underscore locale (Android)", () => expect(pickVoice([v("he_IL", "h")], "he-IL")?.name).toBe("h"));
  it("prefers an on-device voice", () => expect(pickVoice([v("en-US", "net", false), v("en-US", "dev")], "en-US")?.name).toBe("dev"));
  it("returns undefined when there is no Hebrew voice", () => expect(pickVoice([v("en-US", "a")], "he-IL")).toBeUndefined());
});

it("maps the answer language to a speech locale", () => {
  expect(speechLangOf("he")).toBe("he-IL");
  expect(speechLangOf("en")).toBe("en-US");
});
