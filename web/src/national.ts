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
/** The whole static file. */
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

/** The national ranking at the default weights, in the order score_airports gives, each row with its place inside its hub class. */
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
    "score",
    WEIGHTS,
    data.airports.map((a) => a.metrics),
  );

/** The FAA hub classes from large to non-hub: the order of the tabs and of the tables. */
export const HUB_ORDER = ["L", "M", "S", "N"];

/** The top candidates of one hub class, for one tab of the landing overview. */
export interface ClassTop {
  hub: string;
  total: number; // airports of this class that have a score: what classRank is out of
  rows: RankedRow[];
}
/** The first `n` terminal candidates of each hub class, large hubs first. Airports held back by a constraint or without a score are not candidates. */
export function topPerClass(rows: RankedRow[], n: number): ClassTop[] {
  return HUB_ORDER.flatMap((hub) => {
    const inClass = rows.filter((r) => r.hub === hub);
    const top = inClass.filter((r) => r.type === "terminal" && r.score !== null).slice(0, n);
    return top.length ? [{ hub, total: inClass.filter((r) => r.score !== null).length, rows: top }] : [];
  });
}

/** The question a click on an airport puts in the question box. */
export const askAbout = (r: Pick<RankedRow, "iata" | "name">, lang: "en" | "he" = "en") =>
  // Hebrew leaves the English name out: a long name would make the question read as English, and the answer would come in English.
  lang === "he" ? `ספרו לי על ${r.iata}` : `Tell me about ${r.iata}${r.name ? ` (${r.name})` : ""}`;

/** The question a "compare" on the map writes, once the second airport is picked. */
export const compareQuestion = (a: string, b: string, lang: "en" | "he" = "en") =>
  lang === "he" ? `השוו בין ${a} ל-${b} כמועמדים להרחבת טרמינל` : `Compare ${a} and ${b} as candidates for terminal expansion`;

/** "Add to my question": the airport's code goes at the end of what the reader typed, once. */
export const addToQuestion = (current: string, code: string): string => {
  const text = current.trimEnd();
  if (!text) return code;
  if (new RegExp(`(^|[^A-Za-z0-9])${code}([^A-Za-z0-9]|$)`, "i").test(text)) return current;
  return `${text} ${code}`;
};

/**
 * What the question box holds after a click on an airport. The click writes its question only into an empty box, or over the
 * question an earlier click wrote (`last`): text the reader typed is never replaced.
 */
export const fillQuestion = (current: string, last: string | undefined, next: string): string =>
  current.trim() === "" || current === last ? next : current;

/** What the reader is told when the file cannot be used. */
const MISSING = "The national overview could not be loaded. You can still ask a question below.";
/** The least a body must have to be the overview file: a list of airports, each with a code and metrics. */
const isData = (x: unknown): x is OverviewData =>
  Array.isArray((x as OverviewData | null)?.airports) &&
  (x as OverviewData).airports.every((a) => typeof a?.iata === "string" && a.metrics);

let shared: Promise<OverviewData> | undefined;
let loaded: OverviewData | undefined;
/**
 * The overview file, fetched once for the page: the landing page draws it, and a re-ranked answer needs it for the national place in the class.
 * A failed load is tried once more straight away; if that fails too the caller is told, and the next call starts again.
 */
export const nationalData = (load: () => Promise<OverviewData> = loadOverview): Promise<OverviewData> =>
  (shared ??= load()
    .catch(() => load())
    .then(
      (data) => (loaded = data),
      (e: unknown) => {
        shared = undefined;
        throw e;
      },
    ));
/** The overview file if it is already here, without waiting: so a table can use it in the same render. */
export const nationalNow = (): OverviewData | undefined => loaded;
/** For tests: forget the loaded file. */
export const forgetNational = () => {
  shared = undefined;
  loaded = undefined;
};

/** Place of each row among the rows of its own hub class, in the order given (1 = first): what a table can say when the national place is not known. */
export function placeInTable(rows: Pick<RankedRow, "iata" | "hub">[]): Map<string, number> {
  const seen: Record<string, number> = {};
  return new Map(rows.map((r) => [r.iata, (seen[r.hub] = (seen[r.hub] ?? 0) + 1)]));
}

/** Reads /overview.json. A missing file is a 404 on the site, but a dev server or a proxy may answer with an HTML page (status 200), so check the type and the shape, not only the status. */
export async function loadOverview(fetchFn: typeof fetch = fetch): Promise<OverviewData> {
  const r = await fetchFn("/overview.json");
  if (!r.ok || !(r.headers.get("content-type") ?? "").includes("json")) throw new Error(MISSING);
  const body: unknown = await r.json().catch(() => null);
  if (!isData(body)) throw new Error(MISSING);
  return body;
}
