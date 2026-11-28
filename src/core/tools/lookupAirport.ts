import { z } from "zod";
import { defineTool, ToolError, type SourceRef } from "../agent/tools.js";
import type { DataStore } from "../data/store.js";

// Resolves an IATA code, airport name or city to the airport's basic facts + FAA enplanements + runways.

export interface AirportFacts {
  iata: string;
  name: string;
  municipality: string | null;
  state: string | null;
  region: string | null;
  lat: number;
  lon: number;
  hub: string | null; // FAA hub class L/M/S/N (CY2025)
  enpl_2025: number | null;
  enpl_2024: number | null;
  runways: number;
  longest_runway_ft: number | null;
}

const SQL = `SELECT a.iata, a.name, a.municipality, a.state, a.region, a.lat, a.lon, e.hub,
  e.enplanements AS enpl_2025,
  (SELECT enplanements FROM enplanements_cy WHERE locid = a.iata AND year = 2024) AS enpl_2024,
  (SELECT count(*) FROM runway r WHERE r.iata = a.iata AND r.closed = 0) AS runways,
  (SELECT max(length_ft) FROM runway r WHERE r.iata = a.iata AND r.closed = 0) AS longest_runway_ft
FROM airport a LEFT JOIN enplanements_cy e ON e.locid = a.iata AND e.year = 2025`;

export async function findAirports(data: DataStore, query: string, limit = 5): Promise<AirportFacts[]> {
  const q = query.trim();
  const exact = await data.all<AirportFacts>(`${SQL} WHERE a.iata = ?`, [q.toUpperCase()]);
  if (exact.length) return exact;
  // Name/city match, commercial airports first (by enplanements).
  return data.all<AirportFacts>(`${SQL} WHERE a.name LIKE ? OR a.municipality LIKE ? ORDER BY e.enplanements DESC NULLS LAST LIMIT ?`, [`%${q}%`, `%${q}%`, limit]);
}

async function sourceMeta(data: DataStore, source: string) {
  return (await data.all<{ url: string; data_through: string }>("SELECT url, data_through FROM source_meta WHERE source = ?", [source]))[0];
}

export const lookupAirport = defineTool({
  name: "lookup_airport",
  description:
    "Find a US airport by IATA code (e.g. 'SFO'), name or city. Returns location, state, region, FAA hub class, " +
    "FAA enplanements CY2024/CY2025, runway count and longest runway. Use it to resolve names like 'Santa Ana' to codes.",
  schema: z.object({ query: z.string().min(2).max(80).describe("IATA code, airport name or city") }),
  async run({ query }, { data }) {
    const matches = await findAirports(data, query);
    if (!matches.length) throw new ToolError(`no US commercial airport matches "${query}"`);
    const enpl = await sourceMeta(data, "faa_enplanements_cy2025");
    const sources: SourceRef[] = [
      { source: "FAA CY2025 Commercial Service Enplanements", url: enpl?.url, dataThrough: "2025-12", caveat: "boardings (enplanements), not total passengers" },
      { source: "OurAirports airports + runways", dataThrough: (await sourceMeta(data, "ourairports_airports"))?.data_through },
    ];
    return { matches, sources };
  },
});
