import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { answerFromCode } from "../../src/core/agent/router.js";
import { airportTools } from "../../src/core/index.js";
import { nodeStore } from "../../src/cli/nodeStore.js";

// The router by itself: which tools it runs for a question when no model answered. Real tools, real data, no agent loop.
const data = nodeStore(join(import.meta.dirname, "../../data/serving.sqlite"));
const tools = new Map(airportTools().map((t) => [t.name, t]));

/** What the router did: every lookup it tried (kept or not), and the calls whose result goes into the reply. */
async function route(message: string) {
  const lookups: string[] = [];
  const kept: [string, unknown][] = [];
  const more = await answerFromCode(message, async (name, input, keep) => {
    if (name === "lookup_airport" && !keep) lookups.push((input as { query: string }).query);
    try {
      const out = (await tools.get(name)!.run(tools.get(name)!.schema.parse(input), { data })) as Record<string, unknown>;
      if (keep) kept.push([name, input]);
      return out;
    } catch {
      return undefined;
    }
  });
  return { lookups, kept, more };
}

describe("router: what is looked up as an airport name", () => {
  it("an ordinary word is never looked up", async () => {
    for (const q of [
      "Tell me something. What Is The Busiest Airport? Show Me, Please. Compare Them.",
      "which is the busiest airport, and is the main airport a major airport?",
      "Long haul or Short haul? Tell me which is Best.",
    ])
      expect(await route(q), q).toEqual({ lookups: [], kept: [], more: false });
  });

  it("an unknown code is the only lookup of its question", async () => {
    expect(await route("Tell me about XQZ airport.")).toEqual({ lookups: ["XQZ"], kept: [], more: false });
  });

  it("T.F. Green and TF Green are PVD", async () => {
    expect(await route("Is T.F. Green congested?")).toEqual({
      lookups: ["Green"],
      kept: [["get_delay_stats", { airports: ["PVD"] }]],
      more: false,
    });
    expect((await route("How busy is TF Green?")).kept).toEqual([["lookup_airport", { query: "PVD" }]]);
    expect((await route("Tell me about Green airport")).kept).toEqual([["lookup_airport", { query: "PVD" }]]);
  });

  it("a word that starts a place name is ordinary only when it stands alone", async () => {
    expect((await route("How Busy Is Long Beach, and What About New Orleans?")).kept).toEqual([
      ["lookup_airport", { query: "LGB" }],
      ["lookup_airport", { query: "MSY" }],
    ]);
    expect((await route("Is Green Bay congested?")).kept).toEqual([["get_delay_stats", { airports: ["GRB"] }]]);
    expect((await route("Delays at Grand Rapids and Little Rock")).kept).toEqual([["get_delay_stats", { airports: ["GRR", "LIT"] }]]);
    expect((await route("Is it a Long way, a New thing or a Great one?")).lookups).toEqual([]);
  });

  it("ordinary words in front of a name are dropped, and the name still resolves", async () => {
    expect(await route("Compare Boston and Denver")).toMatchObject({ lookups: ["Boston", "Denver"] });
    expect(await route("Is Bradley busy?")).toMatchObject({ lookups: ["Bradley"], kept: [["lookup_airport", { query: "BDL" }]] });
    expect((await route("What About Will Rogers?")).kept).toEqual([["lookup_airport", { query: "OKC" }]]);
  });

  it("a Hebrew question has no capital letters: only a code is looked up", async () => {
    expect((await route("מה שלומך היום? ספר לי משהו")).lookups).toEqual([]);
    expect((await route("מה העיכובים ב-SFO?")).lookups).toEqual(["SFO"]);
  });
});
