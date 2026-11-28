import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { analyse, GROUPS, kendallTau, markdown, WEIGHT_SETS } from "../../scripts/sensitivity.js";
import { nodeStore } from "../../src/cli/nodeStore.js";
import { loadMetrics } from "../../src/core/data/metrics.js";
import { WEIGHTS } from "../../src/core/scoring/config.js";
import { normaliseWeights } from "../../src/core/scoring/score.js";

const FILE = join(import.meta.dirname, "../../data/serving.sqlite");

describe("weight sensitivity script", () => {
  it("its base set is the production weights from config.ts", () => {
    expect(WEIGHT_SETS[0]!.id).toBe("base");
    expect(WEIGHT_SETS[0]!.w).toEqual(normaliseWeights(WEIGHTS));
    expect(WEIGHT_SETS[0]!.label).toBe(
      `base (${["growth", "pressure", "scale", "mix", "size"].map((k) => Math.round(WEIGHTS[k as keyof typeof WEIGHTS] * 100)).join("/")})`,
    );
  });

  it("every set sums to 1 and the groups are the three the doc reports", () => {
    for (const s of WEIGHT_SETS) expect(Object.values(s.w).reduce((a, b) => a + b, 0)).toBeCloseTo(1, 10);
    expect(GROUPS.map((g) => g.id)).toEqual(["ne", "S", "M"]);
  });

  it("kendall tau-b: 1 for the same order, -1 for the reverse, ties handled", () => {
    expect(kendallTau([1, 2, 3], [1, 2, 3])).toBe(1);
    expect(kendallTau([1, 2, 3], [3, 2, 1])).toBe(-1);
    expect(kendallTau([1, 2, 3], [1, 2, 2])).toBeCloseTo(0.8165, 3);
    expect(kendallTau([1, 1, 1], [1, 2, 3])).toBe(0);
  });

  it("kendall tau throws on mismatched sets and on fewer than 2 airports", () => {
    expect(() => kendallTau([1, 2], [1, 2, 3])).toThrow(/same airports/);
    expect(() => kendallTau([1], [1])).toThrow(/at least 2/);
    expect(() => kendallTau([], [])).toThrow(/at least 2/);
  });

  it.skipIf(!existsSync(FILE))("the table in DESIGN.md is exactly what the script prints", async () => {
    const doc = readFileSync(join(import.meta.dirname, "../../DESIGN.md"), "utf8");
    const m = /<!-- sensitivity:start -->\n([\s\S]*?)\n<!-- sensitivity:end -->/.exec(doc);
    expect(m, "markers missing in DESIGN.md").not.toBeNull();
    const out = markdown(analyse(await loadMetrics(nodeStore(FILE))));
    expect(m![1]).toBe(out);
  });
});
