import { z } from "zod";
import { defineTool, toMonth, ToolError, type SourceRef } from "../agent/tools.js";
import type { DataStore } from "../data/store.js";
import { cachedAll } from "../data/cache.js";
import { divisionOf, stateCode } from "../data/regions.js";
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
  est_total_passengers_2025?: number | null; // 2 x boardings, to 3 significant digits (42,000,000): an estimate must not read as an exact count
  runways: number;
  longest_runway_ft: number | null;
}

const SQL = `SELECT a.iata, a.name, a.municipality, a.state, a.lat, a.lon, a.hub_class AS hub,
  a.enpl_2025,
  (SELECT enplanements FROM enplanements_cy WHERE locid = a.iata AND year = 2024) AS enpl_2024,
  a.runway_count AS runways, a.longest_runway_ft
FROM airport a`;

// Names people use that the LIKE search would get wrong.
const ALIASES = new Map([
  ["la", "LAX"],
  ["l.a.", "LAX"],
  ["santa ana", "SNA"],
  ["anchorage", "ANC"],
]);
/** The airport an alias stands for, or undefined. */
export const aliasOf = (text: string): string | undefined => ALIASES.get(text.toLowerCase());

// Metro areas with more than one commercial airport: the airports people mean, said out loud in `assumed`. Any other metro is not guessed.
const BAY_AREA = ["SFO", "OAK", "SJC"];
const NEW_YORK = ["JFK", "LGA", "EWR"];
const WASHINGTON = ["DCA", "IAD", "BWI"];
// Keys are the name in lower case without "the", dots, commas and a final "area" / "metro" / "metro area" (the Bay Area keeps its "area"). A bare "Washington" or "Bay" is not a metro.
const METROS = new Map([
  ["bay area", BAY_AREA],
  ["sf bay area", BAY_AREA],
  ["san francisco bay area", BAY_AREA],
  ["new york", NEW_YORK],
  ["new york city", NEW_YORK],
  ["nyc", NEW_YORK],
  ["washington dc", WASHINGTON],
  ["dc", WASHINGTON],
  ["chicago", ["ORD", "MDW"]],
]);
const metroKey = (text: string) =>
  text
    .toLowerCase()
    .replace(/[.,]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^the /, "")
    .replace(/(?<!^bay|^sf bay|^san francisco bay) (metro area|metro|area)$/, "");
/** The airports of a metro area ("the Bay Area", "Washington, D.C." -> its list), or undefined. */
export const metroOf = (text: string): string[] | undefined => METROS.get(metroKey(text));

/** "Portland Maine", "Portland, ME" -> the city and the state code; undefined when the text does not end in a state. */
function cityState(q: string): { city: string; state: string } | undefined {
  const words = q.replace(/,/g, " ").split(/\s+/).filter(Boolean);
  for (let i = 1; i < words.length; i++) {
    const state = stateCode(words.slice(i).join(" "));
    if (state) return { city: words.slice(0, i).join(" "), state };
  }
  return undefined;
}

/** Put a backslash before % _ \ so they match themselves in a LIKE pattern. */
const escapeLike = (q: string) => q.replace(/[\\%_]/g, "\\$&");

async function findAirports(data: DataStore, query: string, limit = 5): Promise<{ matches: AirportFacts[]; assumed?: string }> {
  const q = query.trim();
  const code = aliasOf(q);
  const exact = await data.all<AirportFacts>(`${SQL} WHERE a.iata = ?`, [(code ?? q).toUpperCase()]);
  if (exact.length) return { matches: withRegion(exact), assumed: code ? `${q} taken as ${code}` : undefined };
  const metro = metroOf(q);
  if (metro) {
    const rows = await data.all<AirportFacts>(
      `${SQL} WHERE a.iata IN (${metro.map(() => "?").join(", ")}) ORDER BY a.enpl_2025 DESC`,
      metro,
    );
    return { matches: withRegion(rows), assumed: `${q} taken as its commercial airports ${metro.join(", ")}` };
  }
  // Any other two-letter query is too vague to search by name.
  if (/^[A-Za-z]{2}$/.test(q))
    throw new ToolError(`two-letter query "${q}" is not recognised; use a 3-letter IATA code or an airport name`);
  if (!q.replace(/[%_]/g, "").trim()) return { matches: [] }; // only wildcards would match every airport
  // "Portland Maine": the city inside that state only. No match there falls through to the plain name search.
  const place = cityState(q);
  if (place) {
    const inState = await data.all<AirportFacts>(
      `${SQL} WHERE a.state = ? AND (a.municipality LIKE ? ESCAPE '\\' OR a.name LIKE ? ESCAPE '\\') ORDER BY a.enpl_2025 DESC NULLS LAST LIMIT ?`,
      [place.state, `%${escapeLike(place.city)}%`, `%${escapeLike(place.city)}%`, limit],
    );
    if (inState.length) return { matches: withRegion(inState) };
  }
  // Name or city, commercial airports first (by enplanements). The pattern is a parameter, never part of the SQL text.
  const like = `%${escapeLike(q)}%`;
  const matches = await data.all<AirportFacts>(
    `${SQL} WHERE a.name LIKE ? ESCAPE '\\' OR a.municipality LIKE ? ESCAPE '\\' ORDER BY a.enpl_2025 DESC NULLS LAST LIMIT ?`,
    [like, like, limit],
  );
  return { matches: withRegion(matches) };
}

const withRegion = (rows: AirportFacts[]) =>
  rows.map((r) => ({
    ...r,
    region: divisionOf(r.state),
    est_total_passengers_2025: r.enpl_2025 ? Number((r.enpl_2025 * 2).toPrecision(3)) : null,
  }));

async function sourceMeta(data: DataStore, source: string) {
  return (
    await cachedAll<{ source: string; url: string; data_through: string }>(
      data,
      "source_meta",
      "SELECT source, url, data_through FROM source_meta",
    )
  ).find((r) => r.source === source);
}

export const lookupAirport = defineTool({
  name: "lookup_airport",
  description:
    "Find a US airport by IATA code (e.g. 'SFO'), name, city or 'city state' ('Portland Maine'). Returns location, state, region, FAA hub class, " +
    "FAA enplanements (boardings) CY2024/CY2025, est_total_passengers_2025 (boardings x 2, rounded, an estimate: use it when the user speaks of 'passengers' and call it 'about'), runway count and longest runway. Use it to resolve names like 'Santa Ana' to codes. " +
    "Four metro areas return all their airports: Bay Area (SFO, OAK, SJC), New York (JFK, LGA, EWR), Washington DC (DCA, IAD, BWI), Chicago (ORD, MDW).",
  schema: z
    .object({ query: z.string().min(2).max(80).describe("IATA code, airport name, city, 'city state' or one of the four metro areas") })
    .strict(),
  async run({ query }, { data }) {
    const { matches, assumed } = await findAirports(data, query);
    if (!matches.length) throw new ToolError(`no US commercial airport matches "${query}"`);
    const enpl = await sourceMeta(data, "faa_enplanements_cy2025");
    const sources: SourceRef[] = [
      {
        source: "FAA CY2025 Commercial Service Enplanements",
        url: enpl?.url,
        dataThrough: "2025-12",
        caveat: "boardings (enplanements); total passengers, arrivals included, are about twice that and are only estimated here",
      },
      { source: "OurAirports airports + runways", dataThrough: toMonth((await sourceMeta(data, "ourairports_airports"))?.data_through) },
    ];
    return { matches, assumed, assumptions: [...BASE, ...(assumed ? [assumed] : [])], sources };
  },
});
