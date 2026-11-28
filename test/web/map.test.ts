import { statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { GROUPS, groupOf } from "../../web/src/mapGroups.js";
import type { Answer } from "../../web/src/types.js";
import fixture from "../fixtures/ask-score-new-england.json" with { type: "json" };

const rows = (fixture as unknown as Answer).toolResults[0]!.result.full!.rows!;

describe("US map", () => {
  it("every row of a saved answer has a location and a colour group", () => {
    for (const r of rows) {
      expect(r.lat).toBeTypeOf("number");
      expect(r.lon).toBeTypeOf("number");
      expect(GROUPS.map((g) => g.id)).toContain(groupOf(r));
    }
  });
  it("groups follow the verdict text and the kind of opportunity", () => {
    expect(groupOf({ verdict: "Strong candidate", type: "terminal" })).toBe("strong");
    expect(groupOf({ verdict: "Airfield-constrained: capacity play is airside, not terminal", type: "airside" })).toBe("airside");
    expect(groupOf({ verdict: "Constrained by cap or curfew: not a terminal play", type: "constrained-by-law" })).toBe("law");
    expect(groupOf({ verdict: "Insufficient data - not ranked", type: "terminal" })).toBe("other");
  });
  it("the embedded outline stays small", () => {
    expect(statSync(join(import.meta.dirname, "../../web/src/usOutline.ts")).size).toBeLessThan(15_000);
  });
});
