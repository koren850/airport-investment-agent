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

import { createRecognizer, type Recognition } from "../web/src/voice/recognizer.js";

describe("recognizer", () => {
  class Fake implements Recognition {
    static made: Fake[] = [];
    lang = "";
    interimResults = false;
    started = 0;
    stopped = 0;
    aborted = 0;
    onresult: Recognition["onresult"] = null;
    onerror: Recognition["onerror"] = null;
    onend: Recognition["onend"] = null;
    constructor() {
      Fake.made.push(this);
    }
    start() {
      this.started++;
    }
    stop() {
      this.stopped++;
    }
    abort() {
      this.aborted++;
    }
    hear(text: string) {
      this.onresult?.({ results: [[{ transcript: text }]] });
    }
  }
  const setup = () => {
    Fake.made = [];
    const log = { text: [] as string[], errors: [] as string[], listening: [] as boolean[] };
    const rec = createRecognizer(Fake, {
      text: (t) => log.text.push(t),
      error: (m) => log.errors.push(m),
      listening: (on) => log.listening.push(on),
    });
    return { rec, log };
  };

  it("passes on what it hears, in the chosen language", () => {
    const { rec, log } = setup();
    rec.start("he-IL");
    Fake.made[0]!.hear("שלום");
    expect(Fake.made[0]!.lang).toBe("he-IL");
    expect(log.text).toEqual(["שלום"]);
    expect(log.listening).toEqual([true]);
  });
  it("a second start in the same tick does not open a second recognition", () => {
    const { rec } = setup();
    rec.start("en-US");
    rec.start("en-US");
    expect(Fake.made).toHaveLength(1);
    expect(Fake.made[0]!.started).toBe(1);
  });
  it("after abort a late result is dropped, and listening is off at once", () => {
    const { rec, log } = setup();
    rec.start("en-US");
    const first = Fake.made[0]!;
    const late = first.onresult!; // the browser may still hold the old handler
    first.hear("which airports");
    rec.abort();
    first.hear("which airports in new england");
    late({ results: [[{ transcript: "late" }]] });
    expect(first.aborted).toBe(1);
    expect(log.text).toEqual(["which airports"]);
    expect(log.listening).toEqual([true, false]);
  });
  it("the end and the error of an aborted recognition do not touch the next one", () => {
    const { rec, log } = setup();
    rec.start("en-US");
    const first = Fake.made[0]!;
    rec.abort();
    rec.start("en-US");
    first.onerror?.({ error: "aborted" });
    first.onend?.();
    expect(log.errors.filter(Boolean)).toEqual([]);
    expect(log.listening).toEqual([true, false, true]); // still listening on the second
    rec.start("en-US");
    expect(Fake.made).toHaveLength(2);
  });
  it("stop keeps the last result; a new start works after the end", () => {
    const { rec, log } = setup();
    rec.start("en-US");
    rec.stop();
    Fake.made[0]!.hear("final words");
    Fake.made[0]!.onend?.();
    expect(log.text).toEqual(["final words"]);
    rec.start("en-US");
    expect(Fake.made).toHaveLength(2);
  });
  it("a start while the last recognition is still ending drops it and listens again", () => {
    const { rec, log } = setup();
    rec.start("en-US");
    expect(rec.active()).toBe(true);
    rec.stop(); // its end is still on the way
    expect(rec.active()).toBe(false);
    rec.start("en-US");
    expect(Fake.made).toHaveLength(2);
    expect(Fake.made[0]!.aborted).toBe(1);
    Fake.made[0]!.onend?.(); // the old end arrives late: it must not turn listening off
    expect(log.listening.at(-1)).toBe(true);
    expect(rec.active()).toBe(true);
  });
  it("names a blocked microphone; abort with nothing running is harmless; no API means no start", () => {
    const { rec, log } = setup();
    rec.abort();
    rec.start("en-US");
    Fake.made[0]!.onerror?.({ error: "not-allowed" });
    expect(log.errors.at(-1)).toMatch(/microphone is blocked/);
    const none = createRecognizer(undefined, {
      text: () => {},
      error: () => {},
      listening: () => {
        throw new Error("must not be called");
      },
    });
    none.start("en-US");
  });
});

it("speechText stays fast on a long run of '['", () => {
  // Not a wall-clock limit (that fails on a busy machine): 10 times the input may take about 10 times as long, never 100 times (quadratic).
  const time = (n: number) => {
    const t0 = performance.now();
    speechText("[".repeat(n) + "](x)");
    return performance.now() - t0;
  };
  time(10_000); // warm up
  const small = Math.max(time(10_000), 1);
  expect(time(100_000)).toBeLessThan(small * 40 + 200);
});
