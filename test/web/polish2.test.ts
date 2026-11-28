import { describe, expect, it } from "vitest";
import { countText } from "../../web/src/stage.js";
import { columnCount, hiddenIn, tierOf } from "../../web/src/tiers.js";
import { labelsFor } from "../../web/src/labels.js";
import { sameBox, zoomBox, FULL_BOX } from "../../web/src/usProjection.js";

describe("the figures on their way up", () => {
  it("shows no sign before there is a value to sign", () => {
    expect(countText(0, "+")).toBe("0");
    expect(countText(1234, "+")).toBe("+1,234");
    expect(countText(5, "")).toBe("5");
  });
});

describe("the ranking table in a narrow box", () => {
  it("picks a tier by width", () => {
    expect(tierOf(1000)).toBe("wide");
    expect(tierOf(699)).toBe("narrow");
    expect(tierOf(491)).toBe("narrow");
    expect(tierOf(358)).toBe("tight");
  });
  it("gives way column by column: the breakdown row spans what is shown", () => {
    expect(columnCount("wide")).toBe(8);
    expect(columnCount("narrow")).toBe(5); // #, airport, score, verdict, added
    expect(columnCount("tight")).toBe(4);
    expect(hiddenIn("narrow", "wide")).toBe(false);
    expect(hiddenIn("tight", "narrow")).toBe(false);
    expect(hiddenIn(undefined, "tight")).toBe(false);
  });
});

describe("the map's view box", () => {
  it("compares by value", () => {
    expect(sameBox(FULL_BOX, { ...FULL_BOX })).toBe(true);
    expect(sameBox(FULL_BOX, { ...FULL_BOX, w: FULL_BOX.w - 1 })).toBe(false);
    const pts: [number, number][] = [
      [100, 100],
      [150, 140],
    ];
    expect(sameBox(zoomBox(pts), zoomBox(pts))).toBe(true);
  });
});

describe("the page chrome words", () => {
  it("exist in both languages", () => {
    for (const lang of ["en", "he"] as const) {
      const t = labelsFor(lang);
      for (const k of [
        "conversation",
        "yourQuestion",
        "placeholder",
        "examplesLabel",
        "holdToSpeak",
        "askBtn",
        "footNote",
        "footLink",
      ] as const)
        expect(t[k].length).toBeGreaterThan(0);
    }
    expect(labelsFor("he").placeholder).not.toBe(labelsFor("en").placeholder);
  });
});
