import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { nodeStore } from "../../src/cli/nodeStore.js";
import { airportTools } from "../../src/core/index.js";
import { labelsFor } from "../../web/src/labels.js";
import { LOWER_48 } from "../../web/src/mapView.js";
import { overviewRows, toOverview } from "../../web/src/national.js";
import {
  codesLabel,
  countAt,
  createStore,
  entryOf,
  historyOf,
  type Hover,
  rankingLabel,
  revealBy,
  sameHover,
  stageRows,
} from "../../web/src/stage.js";
import type { Answer, RankedRow } from "../../web/src/types.js";

// The map pane is one map and every answer is a view of it. Real tool output goes in, as the page gets it from /api/ask.
const data = nodeStore(join(import.meta.dirname, "../../data/serving.sqlite"));
type Results = Answer["toolResults"];
const run = async (name: string, input: unknown): Promise<Results[number]> => {
  const tool = airportTools().find((t) => t.name === name)!;
  return { name, input, result: (await tool.run(tool.schema.parse(input) as never, { data })) as Results[number]["result"] };
};
const national = async () => overviewRows(toOverview((await run("score_airports", { minHub: "N" })).result.full!.rows!));
const en = labelsFor("en");
const he = labelsFor("he");

describe("the view of an answer on the map", () => {
  it("a regional ranking: named after the region, its airports marked, the map on their box, the dots in its own verdicts", async () => {
    const answer = { toolResults: [await run("score_airports", { region: "new-england" })] };
    const view = entryOf(answer, 0, await national(), en)!;
    expect(view.label).toBe("New England");
    expect(view.focus).toContain("BOS");
    expect(view.focus).toHaveLength(answer.toolResults[0]!.result.full!.rows!.length);
    const [west, south, east, north] = view.box!;
    expect(west).toBeGreaterThan(-75);
    expect(east).toBeLessThan(-66);
    expect(south).toBeGreaterThan(40);
    expect(north).toBeLessThan(48);
    expect(view.rows).toBe(answer.toolResults[0]!.result.full!.rows);
  });
  it("a country-wide ranking: the lower 48, and no airport stands out", async () => {
    const view = entryOf({ toolResults: [await run("score_airports", { minHub: "N" })] }, 2, [], en)!;
    expect(view).toMatchObject({ id: 2, label: "All US", focus: [], box: LOWER_48 });
  });
  it("two airports compared: both marked, named 'LAX vs SNA' (in Hebrew with its own word)", async () => {
    const answer = { toolResults: [await run("get_delay_stats", { airports: ["LAX", "SNA"] })] };
    const all = await national();
    expect(entryOf(answer, 1, all, en)).toMatchObject({ label: "LAX vs SNA", focus: ["LAX", "SNA"], rows: [] });
    expect(entryOf(answer, 1, all, he)!.label).toBe(`LAX ${he.versus} SNA`);
  });
  it("one airport: named by its code; the airports its tools only mention are marked too, but do not name the view", async () => {
    const all = await national();
    expect(entryOf({ toolResults: [await run("get_unmet_demand_proxies", { airport: "SFO" })] }, 0, all, en)).toMatchObject({
      label: "SFO",
      focus: ["SFO"],
    });
    const routes = entryOf({ toolResults: [await run("get_route_mix", { airport: "ANC" })] }, 0, all, en)!;
    expect(routes.label).toBe("ANC");
    expect(routes.focus[0]).toBe("ANC");
  });
  it("an answer that names no airport has no view", async () => {
    expect(entryOf({ toolResults: [] }, 0, await national(), en)).toBeUndefined();
    expect(entryOf({ toolResults: [await run("calculate", { a: 1, op: "add", b: 2 })] }, 0, await national(), en)).toBeUndefined();
  });
  it("labels: a state by its code, named airports by their codes, many airports counted", () => {
    expect(rankingLabel({ filter: { state: "tx" } }, en)).toBe("TX");
    expect(rankingLabel({ filter: { airports: ["DEN", "SLC"] } }, en)).toBe("DEN vs SLC");
    expect(rankingLabel({ filter: { region: "mid_atlantic" } }, en)).toBe("Mid Atlantic");
    expect(codesLabel(["BOS", "PVD", "BDL", "PWM"], en)).toBe("BOS, PVD +2");
    expect(codesLabel([], en)).toBe("");
  });
});

describe("the view history", () => {
  it("one chip per answer that has a view, in the order asked; a refusal leaves none and the numbers keep their places", async () => {
    const answers: Pick<Answer, "toolResults" | "lang">[] = [
      { lang: "en", toolResults: [await run("score_airports", { region: "new-england" })] },
      { lang: "en", toolResults: [await run("get_delay_stats", { airports: ["LAX", "SNA"] })] },
      { lang: "he", toolResults: [] }, // out of scope: refused without a tool
      { lang: "he", toolResults: [await run("get_unmet_demand_proxies", { airport: "SFO" })] },
    ];
    const history = historyOf(answers, await national(), labelsFor);
    expect(history.map((e) => [e.id, e.label])).toEqual([
      [0, "New England"],
      [1, "LAX vs SNA"],
      [3, "SFO"],
    ]);
  });
  it("a what-if on the same region is a view of its own: the same name, its own rows", async () => {
    const first = { lang: "en" as const, toolResults: [await run("score_airports", { region: "new-england" })] };
    const whatIf = { lang: "en" as const, toolResults: [await run("score_airports", { region: "new-england", weights: { growth: 0.4 } })] };
    const [a, b] = historyOf([first, whatIf], [], labelsFor);
    expect([a!.label, b!.label]).toEqual(["New England", "New England"]);
    expect(b!.rows).not.toBe(a!.rows);
    expect(b!.focus.toSorted()).toEqual(a!.focus.toSorted());
  });
});

describe("the rows the map draws", () => {
  const row = (iata: string, rule: string, more: Partial<RankedRow> = {}): RankedRow =>
    ({ iata, hub: "L", score: 50, range: null, confidence: 1, verdict: rule, flags: [], rule, lat: 40, lon: -100, ...more }) as RankedRow;
  it("without an answer on show: the national rows themselves", () => {
    const all = [row("BOS", "watch")];
    expect(stageRows(all)).toBe(all);
    expect(stageRows(all, [])).toBe(all);
  });
  it("the answer's rows lie over the national ones: its verdict, the national coordinates where it has none, and airports only it has", () => {
    const all = [row("BOS", "watch", { name: "Boston Logan" }), row("PVD", "strong")];
    const own = [row("BOS", "airside", { lat: undefined, lon: undefined, name: undefined }), row("XYZ", "low")];
    const drawn = stageRows(all, own);
    expect(drawn.map((r) => [r.iata, r.rule])).toEqual([
      ["BOS", "airside"],
      ["PVD", "strong"],
      ["XYZ", "low"],
    ]);
    expect(drawn[0]).toMatchObject({ lat: 40, lon: -100, name: "Boston Logan" });
  });
});

describe("the link between a table row and its dot", () => {
  it("the hover store tells its listeners once per change, and not at all for the same airport from the same side", () => {
    const hover = createStore<Hover>(undefined, sameHover);
    const heard = vi.fn();
    const stop = hover.subscribe(heard);
    hover.set({ iata: "BOS", from: "map" });
    hover.set({ iata: "BOS", from: "map" }); // the pointer moved inside the same dot
    expect(heard).toHaveBeenCalledTimes(1);
    hover.set({ iata: "BOS", from: "list" }); // the same airport, now from its row: the map must mark it
    hover.set(undefined);
    expect(heard).toHaveBeenCalledTimes(3);
    expect(hover.get()).toBeUndefined();
    stop();
    hover.set({ iata: "PVD", from: "map" });
    expect(heard).toHaveBeenCalledTimes(3);
  });
  const view = { top: 100, bottom: 500 };
  const table = { top: 150, bottom: 900 };
  it("a row in view stays where it is", () => expect(revealBy({ top: 200, bottom: 240 }, table, view)).toBe(0));
  it("a row below the panel's edge comes up just far enough, with a margin; one above comes down", () => {
    expect(revealBy({ top: 600, bottom: 640 }, table, view)).toBe(640 - (500 - 12));
    expect(revealBy({ top: 60, bottom: 100 }, { top: -300, bottom: 400 }, view)).toBe(60 - (100 + 12));
  });
  it("a table that is not on screen does not pull the conversation to it", () => {
    expect(revealBy({ top: 800, bottom: 840 }, { top: 700, bottom: 1000 }, view)).toBe(0);
    expect(revealBy({ top: -290, bottom: -250 }, { top: -600, bottom: -110 }, view)).toBe(0);
  });
  it("a table just off the edge (under 96 px) counts as there: its row is brought in", () => {
    expect(revealBy({ top: 560, bottom: 600 }, { top: 540, bottom: 900 }, view)).toBe(600 - (500 - 12));
  });
  it("a row taller than the panel is left alone", () => expect(revealBy({ top: 450, bottom: 900 }, table, view)).toBe(0));
});

describe("count-up", () => {
  it("starts at the old value, ends exactly on the new one, and slows down on the way", () => {
    expect(countAt(0, 1000, 0, 700)).toBe(0);
    expect(countAt(0, 1000, 700, 700)).toBe(1000);
    expect(countAt(0, 1000, 5000, 700)).toBe(1000);
    expect(countAt(0, 1000, 350, 700)).toBeGreaterThan(500);
    expect(countAt(200, 100, 350, 700)).toBeLessThan(150);
    expect(countAt(0, 1000, 10, 0)).toBe(1000); // no duration: reduced motion
  });
});
