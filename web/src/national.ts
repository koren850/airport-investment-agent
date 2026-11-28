import { WEIGHTS } from "../../src/core/scoring/config.js";
import type { AirportMetrics } from "../../src/core/scoring/score.js";
import { rerank } from "./rerank.js";
import type { RankedRow } from "./types.js";

// The landing overview: every hub airport, scored in the browser with the core scoring code and the default weights.
// No model call and no Worker request: the inputs are a static file, web/public/overview.json (built by `npm run data:overview`).

/** One airport of the static file: what scoreAirport reads, plus what the map and the lists show. No scores: those are computed on the page. */
export interface OverviewAirport {
  iata: string;
  name?: string;
  hub: string;
  lat?: number;
  lon?: number;
  metrics: AirportMetrics;
}
export interface OverviewData {
  airports: OverviewAirport[];
}

/** The inputs of a full score_airports result (the build script calls the tool), ordered by code so the file does not change with the scoring. */
export const toOverview = (rows: RankedRow[]): OverviewData => ({
  airports: rows
    .filter((r) => r.metrics)
    .map((r) => ({ iata: r.iata, name: r.name, hub: r.hub, lat: r.lat, lon: r.lon, metrics: r.metrics! }))
    .sort((a, b) => a.iata.localeCompare(b.iata)),
});

/** The national ranking at the default weights, in the order score_airports gives. */
export const overviewRows = (data: OverviewData): RankedRow[] =>
  rerank(
    data.airports.map((a) => ({
      ...a,
      addedBoardingsTo2035: a.metrics.addedEnplanements,
      score: null,
      range: null,
      confidence: 0,
      verdict: "",
      flags: [],
    })),
    WEIGHTS,
  );

export const HUB_ORDER = ["L", "M", "S", "N"];

/** Position of each airport among the airports of its own hub class, in the order given (1 = first). Scores are within-class percentiles, so this is the rank that means something. */
export function classRanks(rows: Pick<RankedRow, "iata" | "hub">[]): Map<string, number> {
  const seen: Record<string, number> = {};
  return new Map(rows.map((r) => [r.iata, (seen[r.hub] = (seen[r.hub] ?? 0) + 1)]));
}

export interface ClassTop {
  hub: string;
  total: number; // airports of this class in the ranking
  rows: RankedRow[];
}
/** The first `n` terminal candidates of each hub class, large hubs first. Airports held back by a constraint or without a score are not candidates. */
export function topPerClass(rows: RankedRow[], n: number): ClassTop[] {
  return HUB_ORDER.flatMap((hub) => {
    const inClass = rows.filter((r) => r.hub === hub);
    const top = inClass.filter((r) => r.type === "terminal" && r.score !== null).slice(0, n);
    return top.length ? [{ hub, total: inClass.length, rows: top }] : [];
  });
}

/** The question a click on an airport puts in the question box. */
export const askAbout = (r: Pick<RankedRow, "iata" | "name">) => `Tell me about ${r.iata}${r.name ? ` (${r.name})` : ""}`;

/**
 * What the question box holds after a click on an airport. The click writes its question only into an empty box, or over the
 * question an earlier click wrote (`last`): text the reader typed is never replaced.
 */
export const fillQuestion = (current: string, last: string | undefined, next: string): string =>
  current.trim() === "" || current === last ? next : current;

const MISSING = "The national overview could not be loaded. You can still ask a question below.";
const isData = (x: unknown): x is OverviewData =>
  Array.isArray((x as OverviewData | null)?.airports) &&
  (x as OverviewData).airports.every((a) => typeof a?.iata === "string" && a.metrics);

/** Reads /overview.json. A missing file is answered with index.html (the SPA fallback, status 200), so check the type and the shape, not only the status. */
export async function loadOverview(fetchFn: typeof fetch = fetch): Promise<OverviewData> {
  const r = await fetchFn("/overview.json");
  if (!r.ok || !(r.headers.get("content-type") ?? "").includes("json")) throw new Error(MISSING);
  const body: unknown = await r.json().catch(() => null);
  if (!isData(body)) throw new Error(MISSING);
  return body;
}
