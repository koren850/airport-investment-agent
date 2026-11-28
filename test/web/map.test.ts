import { statSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { nodeStore } from "../../src/cli/nodeStore.js";
import { airportTools } from "../../src/core/tools/airportTools.js";
import { GROUPS, groupOf, offMap } from "../../web/src/mapGroups.js";
import type { RankedRow } from "../../web/src/types.js";
import { locate, MAP_HEIGHT, MAP_WIDTH } from "../../web/src/usProjection.js";

const data = nodeStore(join(import.meta.dirname, "../../data/serving.sqlite"));
const tool = airportTools().find((t) => t.name === "score_airports")!;
const national = async (minHub: string) =>
  ((await tool.run(tool.schema.parse({ minHub }) as never, { data })) as { full: { rows: RankedRow[] } }).full.rows;

describe("US map", () => {
  it("every hub airport has coordinates and a colour group", async () => {
    const rows = await national("N");
    expect(rows.length).toBeGreaterThan(300);
    for (const r of rows) {
      expect(r.lat, r.iata).toBeTypeOf("number");
      expect(r.lon, r.iata).toBeTypeOf("number");
      expect(GROUPS.map((g) => g.id)).toContain(groupOf(r));
    }
  });
  it("only the territories are left off the map, and every dot lies on the page", async () => {
    const rows = await national("N");
    expect(offMap(rows, locate).sort()).toEqual([
      "BQN",
      "CPX",
      "GUM",
      "PPG",
      "PSE",
      "RVR",
      "SIG",
      "SJU",
      "SPN",
      "STT",
      "STX",
      "TNI",
      "VQS",
    ]);
    for (const r of rows) {
      const at = locate(r.lat!, r.lon!);
      if (at) {
        expect(at[0]).toBeGreaterThanOrEqual(0);
        expect(at[0]).toBeLessThanOrEqual(MAP_WIDTH);
        expect(at[1]).toBeGreaterThanOrEqual(0);
        expect(at[1]).toBeLessThanOrEqual(MAP_HEIGHT);
      }
    }
  });
  it("groups follow the verdict rule", () => {
    expect(groupOf({ rule: "strong" })).toBe("strong");
    expect(groupOf({ rule: "strong_dampened" })).toBe("watch");
    expect(groupOf({ rule: "airside" })).toBe("airside");
    expect(groupOf({ rule: "law" })).toBe("law");
    expect(groupOf({ rule: "insufficient_data" })).toBe("other");
    expect(groupOf({})).toBe("other");
  });
  it("the embedded outline stays small", () => {
    expect(statSync(join(import.meta.dirname, "../../web/src/usOutline.ts")).size).toBeLessThan(15_000);
  });
});
