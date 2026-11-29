// The lookup_airport tool, and the alias and metro-area tables the other tools share.

import { z } from "zod";
import { AirportNotFound, defineTool, toMonth, ToolError, type SourceRef } from "../agent/tools.js";
import type { DataStore } from "../data/store.js";
import { cachedAll } from "../data/cache.js";
import { divisionOf, stateCode } from "../data/regions.js";
import { BASE } from "./baseNotes.js";

// Resolves an IATA code, airport name or city to the airport's basic facts + FAA enplanements + runways.

/** One airport as lookup_airport returns it. `region` is the Census division of its state. A null is a value the data does not have. */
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

// City names that mean one airport, checked by hand: names the LIKE search would get wrong, and the ones every data tool takes in place of a code.
// Only these: a city with two airports to choose from (Portland, Springfield) is never guessed.
const ALIASES: [name: string, iata: string][] = [
  ["LA", "LAX"],
  ["L.A.", "LAX"],
  ["Los Angeles", "LAX"],
  ["Santa Ana", "SNA"],
  ["Orange County", "SNA"],
  ["Anchorage", "ANC"],
];
const ALIAS_CODES = new Map(ALIASES.map(([name, iata]) => [name.toLowerCase(), iata]));
/** The names above as the tool descriptions list them: "'LA', 'L.A.', 'Los Angeles', ...". */
export const ALIAS_NAMES = ALIASES.map(([name]) => `'${name}'`).join(", ");
/** The airport an alias stands for ("Santa Ana", "santa ana airport" -> SNA), or undefined. */
export const aliasOf = (text: string): string | undefined =>
  ALIAS_CODES.get(
    text
      .trim()
      .toLowerCase()
      .replace(/\s+/g, " ")
      .replace(/ (international )?airport$/, ""),
  );

// Metro areas with more than one commercial airport: the airports people mean, said out loud in `assumed`. Any other metro is not guessed.
const BAY_AREA = ["SFO", "OAK", "SJC"];
const NEW_YORK = ["JFK", "LGA", "EWR"];
const WASHINGTON = ["DCA", "IAD", "BWI"];
const LOS_ANGELES = ["LAX", "BUR", "LGB", "ONT", "SNA"];
// Keys are the name in lower case without "the", dots, commas and a final "area" / "metro" / "metro area" (the Bay Area keeps its "area"). A bare "Washington" or "Bay" is not a metro.
// Los Angeles is the one name that is both: "LA" and "Los Angeles" are LAX (ALIASES), and only with "area" or "metro" is it the metro area, so its keys are written out.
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
  ...["la", "los angeles"].flatMap((name) =>
    ["area", "metro", "metro area"].map((word): [string, string[]] => [`${name} ${word}`, LOS_ANGELES]),
  ),
  ["greater los angeles", LOS_ANGELES],
]);
const metroKey = (text: string) =>
  text
    .toLowerCase()
    .replace(/[.,]/g, "")
    .replace(/\s+/g, " ")
    .trim()
    .replace(/^the /, "")
    .replace(/(?<!^bay|^sf bay|^san francisco bay|^la|^los angeles) (metro area|metro|area)$/, "");
/** The metro areas as the tool descriptions and errors list them. */
export const METRO_NAMES = "Bay Area, New York, Washington DC, Chicago, LA area";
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

/**
 * The search, in this order: an exact code (or an alias, which is said in `assumed`); a metro area, as all its airports;
 * "city state", inside that state; then any name or city that contains the text, busiest first, at most `limit` rows.
 * A two-letter text that is none of the first two is refused, and a text of only wildcards matches nothing.
 */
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

/** Adds the Census division and the estimated total passengers to each row. */
const withRegion = (rows: AirportFacts[]) =>
  rows.map((r) => ({
    ...r,
    region: divisionOf(r.state),
    est_total_passengers_2025: r.enpl_2025 ? Number((r.enpl_2025 * 2).toPrecision(3)) : null,
  }));

/** One row of source_meta (link and data date) by source id, read through the cache. */
async function sourceMeta(data: DataStore, source: string) {
  return (
    await cachedAll<{ source: string; url: string; data_through: string }>(
      data,
      "source_meta",
      "SELECT source, url, data_through FROM source_meta",
    )
  ).find((r) => r.source === source);
}

/** lookup_airport: finds an airport and returns its basic facts. No match throws AirportNotFound, which data mode reads too. */
export const lookupAirport = defineTool({
  name: "lookup_airport",
  description:
    "Find a US airport by IATA code ('SFO'), name, city or 'city state' ('Portland Maine'). " +
    "Returns state, region, FAA hub class, boardings (FAA enplanements) CY2024/CY2025, est_total_passengers_2025 (boardings x 2, an estimate: " +
    "use it when the user speaks of 'passengers' and call it 'about'), runway count and longest runway. " +
    `A metro area (${METRO_NAMES}) returns all its airports. ` +
    "An airport that is not in the US data gives the error 'not found'.",
  schema: z.object({ query: z.string().min(2).max(80) }).strict(),
  async run({ query }, { data }) {
    const { matches, assumed } = await findAirports(data, query);
    if (!matches.length) throw new AirportNotFound(query.trim());
    const enpl = await sourceMeta(data, "faa_enplanements_cy2025");
    const sources: SourceRef[] = [
      {
        source: "FAA CY2025 Commercial Service Enplanements",
        url: enpl?.url,
        dataThrough: "2025-12",
        caveat: "boardings (enplanements); total passengers, arrivals included, are about twice that and are only estimated here",
      },
      {
        source: "OurAirports airports + runways",
        url: "https://ourairports.com/data/",
        dataThrough: toMonth((await sourceMeta(data, "ourairports_airports"))?.data_through),
      },
    ];
    return { matches, assumed, assumptions: [...BASE, ...(assumed ? [assumed] : [])], sources };
  },
});
