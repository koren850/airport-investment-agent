import { z } from "zod";
import { defineTool, ToolError, type SourceRef } from "../agent/tools.js";
import type { DataStore } from "../data/store.js";
import { cachedAll } from "../data/cache.js";
import { divisionOf } from "../data/regions.js";
import { BASE } from "./baseNotes.js";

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

const SQL = `SELECT a.iata, a.name, a.municipality, a.state, a.lat, a.lon, a.hub_class AS hub,
  a.enpl_2025,
  (SELECT enplanements FROM enplanements_cy WHERE locid = a.iata AND year = 2024) AS enpl_2024,
  a.runway_count AS runways, a.longest_runway_ft
FROM airport a`;

// Names people use that the LIKE search would get wrong.
export const ALIASES: Record<string, string> = { la: "LAX", "l.a.": "LAX", "santa ana": "SNA", anchorage: "ANC" };
/** The airport an alias stands for. Own keys only: "constructor" and "__proto__" are not aliases. */
export const aliasOf = (text: string): string | undefined => { const k = text.toLowerCase(); return Object.hasOwn(ALIASES, k) ? ALIASES[k] : undefined; };

/** Put a backslash before % _ \ so they match themselves in a LIKE pattern. */
const escapeLike = (q: string) => q.replace(/[\\%_]/g, "\\$&");

async function findAirports(data: DataStore, query: string, limit = 5): Promise<{ matches: AirportFacts[]; assumed?: string }> {
  const q = query.trim();
  const code = aliasOf(q);
  const exact = await data.all<AirportFacts>(`${SQL} WHERE a.iata = ?`, [(code ?? q).toUpperCase()]);
  if (exact.length) return { matches: withRegion(exact), assumed: code ? `${q} taken as ${code}` : undefined };
  // Any other two-letter query is too vague to search by name.
  if (/^[A-Za-z]{2}$/.test(q)) throw new ToolError(`two-letter query "${q}" is not recognised; use a 3-letter IATA code or an airport name`);
  if (!q.replace(/[%_]/g, "").trim()) return { matches: [] }; // only wildcards would match every airport
  // Name or city, commercial airports first (by enplanements). The pattern is a parameter, never part of the SQL text.
  const like = `%${escapeLike(q)}%`;
  const matches = await data.all<AirportFacts>(
    `${SQL} WHERE a.name LIKE ? ESCAPE '\\' OR a.municipality LIKE ? ESCAPE '\\' ORDER BY a.enpl_2025 DESC NULLS LAST LIMIT ?`,
    [like, like, limit],
  );
  return { matches: withRegion(matches) };
}

const withRegion = (rows: AirportFacts[]) => rows.map((r) => ({ ...r, region: divisionOf(r.state) }));

async function sourceMeta(data: DataStore, source: string) {
  return (await cachedAll<{ source: string; url: string; data_through: string }>(data, "source_meta", "SELECT source, url, data_through FROM source_meta")).find((r) => r.source === source);
}

export const lookupAirport = defineTool({
  name: "lookup_airport",
  description:
    "Find a US airport by IATA code (e.g. 'SFO'), name or city. Returns location, state, region, FAA hub class, " +
    "FAA enplanements CY2024/CY2025, runway count and longest runway. Use it to resolve names like 'Santa Ana' to codes.",
  schema: z.object({ query: z.string().min(2).max(80).describe("IATA code, airport name or city") }).strict(),
  async run({ query }, { data }) {
    const { matches, assumed } = await findAirports(data, query);
    if (!matches.length) throw new ToolError(`no US commercial airport matches "${query}"`);
    const enpl = await sourceMeta(data, "faa_enplanements_cy2025");
    const sources: SourceRef[] = [
      { source: "FAA CY2025 Commercial Service Enplanements", url: enpl?.url, dataThrough: "2025-12", caveat: "boardings (enplanements), not total passengers" },
      { source: "OurAirports airports + runways", dataThrough: (await sourceMeta(data, "ourairports_airports"))?.data_through },
    ];
    return { matches, assumed, assumptions: [...BASE, ...(assumed ? [assumed] : [])], sources };
  },
});
