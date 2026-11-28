import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  analyse,
  analyseCutoffs,
  CUTOFF_SETS,
  cutoffMarkdown,
  GROUPS,
  kendallTau,
  markdown,
  WEIGHT_SETS,
} from "../../scripts/sensitivity.js";
import { nodeStore } from "../../src/cli/nodeStore.js";
import { loadMetrics } from "../../src/core/data/metrics.js";
import { CUTOFFS, WEIGHTS } from "../../src/core/scoring/config.js";
import { normaliseWeights } from "../../src/core/scoring/score.js";

const FILE = join(import.meta.dirname, "../../data/serving.sqlite");
const DOC = join(import.meta.dirname, "../../docs/scoring.md"); // both tables live here; DESIGN.md 4.8 has the summary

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

  it.skipIf(!existsSync(FILE))("the table in docs/scoring.md is exactly what the script prints", async () => {
    const doc = readFileSync(DOC, "utf8");
    const m = /<!-- sensitivity:start -->\n([\s\S]*?)\n<!-- sensitivity:end -->/.exec(doc);
    expect(m, "markers missing in docs/scoring.md").not.toBeNull();
    const out = markdown(analyse(await loadMetrics(nodeStore(FILE))));
    expect(m![1]).toBe(out);
  });

  it("cut-off sets: each moves one group away from config.ts (multipliers and airside by a fifth, verdict limits by 5)", () => {
    expect(CUTOFF_SETS.map((c) => c.value)).toEqual(["0.56", "0.84", "0.60", "0.90", "4.8", "7.2", "20%", "30%", "60 / 45", "70 / 55"]);
    const [lowX, , , highLaw, lowNas, , , highRate, , strict] = CUTOFF_SETS.map((c) => c.cut);
    expect([lowX!.x.airside_delay, lowX!.x.recent_project, lowX!.x.slot_controlled]).toEqual([0.56, 0.56, CUTOFFS.x.slot_controlled]);
    expect([highLaw!.x.cap_near, highLaw!.x.slot_controlled, highLaw!.x.airside_delay]).toEqual([0.9, 0.9, CUTOFFS.x.airside_delay]);
    expect(lowNas!.airside).toEqual({
      nasMinPerArrival: CUTOFFS.airside.nasMinPerArrival * 0.8,
      arrDelayRate: CUTOFFS.airside.arrDelayRate,
    });
    expect(highRate!.airside.arrDelayRate).toBeCloseTo(CUTOFFS.airside.arrDelayRate * 1.2, 10);
    expect([strict!.verdict.strong, strict!.verdict.watch]).toEqual([CUTOFFS.verdict.strong + 5, CUTOFFS.verdict.watch + 5]);
  });

  it.skipIf(!existsSync(FILE))("the cut-off table in docs/scoring.md is exactly what the script prints", async () => {
    const doc = readFileSync(DOC, "utf8");
    const m = /<!-- cutoffs:start -->\n([\s\S]*?)\n<!-- cutoffs:end -->/.exec(doc);
    expect(m, "markers missing in docs/scoring.md").not.toBeNull();
    const a = analyseCutoffs(await loadMetrics(nodeStore(FILE)));
    expect(m![1]).toBe(cutoffMarkdown(a));
    expect(a.rows).toHaveLength(CUTOFF_SETS.length);
    expect([a.baseTop10.length, a.baseNe3, a.big]).toEqual([10, ["BGR", "PWM", "MVY"], 65]);
  });
});
