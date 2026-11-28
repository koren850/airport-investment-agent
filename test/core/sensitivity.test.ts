import { describe, expect, it } from "vitest";
import { GROUPS, WEIGHT_SETS, kendallTau } from "../../scripts/sensitivity.js";
import { WEIGHTS } from "../../src/core/scoring/config.js";
import { normaliseWeights } from "../../src/core/scoring/score.js";

describe("weight sensitivity script", () => {
  it("its base set is the production weights from config.ts", () => {
    expect(WEIGHT_SETS[0]!.id).toBe("base");
    expect(WEIGHT_SETS[0]!.w).toEqual(normaliseWeights(WEIGHTS));
    expect(WEIGHT_SETS[0]!.label).toBe(`base (${["growth", "pressure", "scale", "mix", "size"].map((k) => Math.round(WEIGHTS[k as keyof typeof WEIGHTS] * 100)).join("/")})`);
  });

  it("every set sums to 1 and the groups are the three the doc reports", () => {
    for (const s of WEIGHT_SETS) expect(Object.values(s.w).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    expect(GROUPS.map((g) => g.id)).toEqual(["ne", "S", "M"]);
  });

  it("kendall tau is 1 for the same order and -1 for the reverse", () => {
    expect(kendallTau(["a", "b", "c"], ["a", "b", "c"])).toBe(1);
    expect(kendallTau(["a", "b", "c"], ["c", "b", "a"])).toBe(-1);
  });
});
