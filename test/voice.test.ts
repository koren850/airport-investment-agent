import { describe, expect, it } from "vitest";
import { currentUtterance, noVoiceNote, pickVoice, speechLangOf, speechText } from "../web/src/voice/speech.js";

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

describe("speechText edge cases", () => {
  it("a markdown link with a URL keeps its text and loses the address completely", () => {
    expect(speechText("See [the FAA data](https://www.faa.gov/data?a=1) now.")).toBe("See the FAA data now.");
  });
  it("skips leading heading lines", () => {
    expect(speechText("# Boston\n## Summary\nBOS is busy.\n\nSecond.")).toBe("BOS is busy.");
    expect(speechText("# Only a heading")).toBe("");
  });
  it("says + > < in words, in the answer's language", () => {
    expect(speechText("A + B > C < D")).toBe("A plus B greater than C less than D");
    expect(speechText("א + ב", 300, "he-IL")).toBe("א פלוס ב");
  });
});

describe("pickVoice and iw-IL", () => {
  const v = (lang: string, name: string) => ({ lang, name, localService: true });
  it("finds the old Hebrew code iw-IL (and iw_IL)", () => {
    expect(pickVoice([v("en-US", "a"), v("iw-IL", "h")], "he-IL")?.name).toBe("h");
    expect(pickVoice([v("iw_IL", "h")], "he-IL")?.name).toBe("h");
  });
  it("does not mistake another language for the same base", () => expect(pickVoice([v("iwx-IL", "x")], "he-IL")).toBeUndefined());
});

describe("noVoiceNote", () => {
  it("only after the voice list loaded, only for Hebrew, only without a voice", () => {
    expect(noVoiceNote("he", undefined, false)).toBe("");
    expect(noVoiceNote("he", undefined, true)).not.toBe("");
    expect(noVoiceNote("he", { name: "h" }, true)).toBe("");
    expect(noVoiceNote("en", undefined, true)).toBe("");
  });
});

describe("currentUtterance", () => {
  it("a late end of the cancelled utterance does not clear the new one", () => {
    const t = currentUtterance<string>();
    t.begin("old");
    t.begin("new"); // speak() again: cancel() will end "old" later
    expect(t.finish("old")).toBe(false);
    expect(t.finish("new")).toBe(true);
  });
  it("after stop() nothing is current", () => {
    const t = currentUtterance<string>();
    t.begin("a");
    t.clear();
    expect(t.finish("a")).toBe(false);
  });
});
