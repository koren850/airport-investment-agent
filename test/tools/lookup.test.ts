import { existsSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { AuditLog } from "../../src/core/index.js";
import { lookupAirport } from "../../src/core/tools/lookupAirport.js";
import { nodeStore } from "../../src/cli/nodeStore.js";

const FILE = join(import.meta.dirname, "../../data/snapshot.sqlite");

// Reads the real snapshot. A fresh clone without it skips these (the serving DB replaces it later).
describe.skipIf(!existsSync(FILE))("lookup_airport", () => {
  const ctx = { data: nodeStore(FILE), audit: new AuditLog() };
  const lookup = (query: string) => lookupAirport.run({ query }, ctx) as Promise<{ matches: { iata: string; name: string }[]; assumed?: string }>;
  const codes = (r: { matches: { iata: string }[] }) => r.matches.map((m) => m.iata);

  it("finds SFO by code", async () => {
    expect((await lookup("SFO")).matches[0]?.name).toMatch(/San Francisco/);
  });

  it('"London" matches GON and LOZ, both in the US', async () => {
    expect(codes(await lookup("London"))).toEqual(expect.arrayContaining(["GON", "LOZ"]));
  });

  it('"Santa Ana" resolves to SNA', async () => {
    expect((await lookup("Santa Ana")).matches[0]?.iata).toBe("SNA");
  });

  it('"LA" is taken as LAX and says so', async () => {
    const r = await lookup("LA");
    expect(r.matches[0]?.iata).toBe("LAX");
    expect(r.assumed).toBe("LA taken as LAX");
  });

  it("any other two-letter query is an error, never a LIKE", async () => {
    await expect(lookup("ZZ")).rejects.toThrow(/two-letter/);
  });

  it("a query of only % or _ finds nothing", async () => {
    for (const q of ["%", "%%", "_", "_%_"]) await expect(lookup(q), q).rejects.toThrow(/no US commercial airport/);
  });

  it("% and _ inside a query are plain characters", async () => {
    await expect(lookup("San%Francisco")).rejects.toThrow(/no US commercial airport/);
  });
});
