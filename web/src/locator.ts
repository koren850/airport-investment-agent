import type { RankedRow } from "./types.js";

// The airports of an answer that has no ranking table (one airport's delays, long-haul share or unmet demand):
// the map of the page goes to them and marks them. Everything comes from the answer itself and from the overview file the landing page
// has already loaded: no request is made for it.

/** An airport as a tool result names it: a code, and whatever else that tool happens to send. */
interface Place {
  iata: string;
  name?: string;
  hub?: string;
  lat?: number;
  lon?: number;
}
const text = (x: unknown): string | undefined => (typeof x === "string" && x ? x : undefined);
const number = (x: unknown): number | undefined => (typeof x === "number" && Number.isFinite(x) ? x : undefined);
const list = (x: unknown): Record<string, unknown>[] =>
  Array.isArray(x) ? x.filter((v): v is Record<string, unknown> => !!v && typeof v === "object") : [];

/**
 * The airports one tool result names: the airport(s) asked about (`main`), others it mentions (long-haul destinations), and what
 * lookup_airport found (`matches`). A lookup is a search: "Portland" finds four airports, and the answer may be about one of them.
 */
function placesOf(result: Record<string, unknown>): { main: Place[]; others: Place[]; matches: Place[] } {
  const full = (result.full && typeof result.full === "object" ? result.full : result) as Record<string, unknown>;
  const place = (o: Record<string, unknown>, code: unknown): Place[] => {
    const iata = text(code);
    return iata ? [{ iata, name: text(o.name), hub: text(o.hub), lat: number(o.lat), lon: number(o.lon) }] : [];
  };
  return {
    main: [
      ...place(full, full.airport), // get_route_mix, get_unmet_demand_proxies
      ...list(full.airports).flatMap((a) => place(a, a.airport)), // get_delay_stats
    ],
    others: list(full.topDestinations).flatMap((d) => place({}, d.dest)),
    matches: list(result.matches).flatMap((m) => place(m, m.iata)), // lookup_airport: the only tool that sends coordinates
  };
}

/** The same airport from two tools: what either one knows. */
const merge = (a: Place | undefined, b: Place): Place => ({
  iata: b.iata,
  name: b.name ?? a?.name,
  hub: b.hub ?? a?.hub,
  lat: b.lat ?? a?.lat,
  lon: b.lon ?? a?.lon,
});

/** What an answer without a ranking puts on the map. */
export interface Locator {
  rows: RankedRow[];
  /** The one airport the answer is about, when there is exactly one: its dot is marked. */
  focus?: string;
  /** The codes of the airports that were asked about (the first rows), without the others the tools only mention. */
  asked: string[];
}

/**
 * The rows an answer puts on the map: the airports its tools were asked about, then others they mention. What lookup_airport
 * found is shown only when no other tool names an airport (the answer is then about the lookup itself); otherwise its matches only
 * lend their coordinates. A place takes its coordinates from the answer (lookup_airport) or, without them, from the national overview
 * rows, which also give the dot its verdict colour and size. A place found in neither is left out; no place, no map.
 */
export function locatorOf(toolResults: { name: string; result: object }[], national: RankedRow[] = []): Locator {
  const known = new Map(national.map((r) => [r.iata, r]));
  const main = new Map<string, Place>();
  const others = new Map<string, Place>();
  const matches = new Map<string, Place>();
  for (const t of toolResults) {
    const found = placesOf(t.result as Record<string, unknown>);
    for (const p of found.main) main.set(p.iata, merge(main.get(p.iata), p));
    for (const p of found.others) others.set(p.iata, p);
    for (const p of found.matches) matches.set(p.iata, p);
  }
  const asked = main.size ? main : matches;
  const row = (p: Place): RankedRow[] => {
    const base = known.get(p.iata);
    const found = matches.get(p.iata);
    p = { ...p, name: p.name ?? found?.name, hub: p.hub ?? found?.hub };
    const lat = p.lat ?? found?.lat ?? base?.lat;
    const lon = p.lon ?? found?.lon ?? base?.lon;
    if (lat === undefined || lon === undefined) return [];
    const blank = { iata: p.iata, name: p.name, hub: p.hub ?? "", score: null, range: null, confidence: 0, verdict: "", flags: [] };
    return [{ ...(base ?? blank), lat, lon }];
  };
  const mainRows = [...asked.values()].flatMap(row);
  const otherRows = [...others.values()].filter((p) => !asked.has(p.iata)).flatMap(row);
  return {
    rows: mainRows.length ? [...mainRows, ...otherRows] : [],
    focus: mainRows.length === 1 ? mainRows[0]!.iata : undefined,
    asked: mainRows.map((r) => r.iata),
  };
}
