// The data tools of the agent (score_airports, get_delay_stats, get_route_mix, get_unmet_demand_proxies) and the list of all six tools.

import { z } from "zod";
import { defineTool, toMonth, ToolError, type SourceRef, type ToolDef } from "../agent/tools.js";
import { seedCoverage, seedCoverageLine } from "../data/context.js";
import { cachedAll } from "../data/cache.js";
import { loadMetrics, type MetricsRow } from "../data/metrics.js";
import { isInformalRegion, REGIONS, regionKey, statesOf } from "../data/regions.js";
import type { DataStore } from "../data/store.js";
import { DATA_YEAR, OTP_WINDOW_LABEL } from "../data/period.js";
import { DELAY_TIE_POINTS, LONG_HAUL_MI, WEIGHTS, type Flag } from "../scoring/config.js";
import { congestion, delayPairs, delayStats, delayTies } from "../scoring/congestion.js";
import { longHaulShare } from "../scoring/longHaul.js";
import { classRanks, normaliseWeights, rankAirports, scoreAirport, SORTS, type AirportMetrics } from "../scoring/score.js";
import { unmetDemand } from "../scoring/unmetDemand.js";
import { BASE, NOTES } from "./baseNotes.js";
import { calculate } from "./calculate.js";
import { ALIAS_NAMES, aliasOf, lookupAirport, METRO_NAMES, metroOf } from "./lookupAirport.js";

/** Position of a hub class in size order: L (large) is 0, N (non-hub) is 3. */
const hubRank = (hub: string): number => "LMSN".indexOf(hub);
const HUB_NAMES = ["large", "medium", "small", "non-hub"]; // in hubRank order

/** The orders score_airports can return: the scorer's own, plus past growth, which the tool sorts itself. */
export const SORT_NAMES = [...SORTS, "growth2019"] as const;

/** All tools the agent gets. */
export function airportTools(): ToolDef[] {
  return [lookupAirport, scoreAirports, getDelayStats, getRouteMix, getUnmetDemandProxies, calculate] as ToolDef[];
}

// Every result: a short copy for the model, the full result (kept for the table and the number check), assumptions, sources.
// The agent sends everything except `full` to the model.
const result = (forModel: object, full: object, assumptions: string[], sources: SourceRef[]) => ({
  ...forModel,
  assumptions,
  sources,
  full,
});

const round2 = (n: number) => Math.round(n * 100) / 100;
/** A fraction as a percent with one decimal (0.8231 -> 82.3); undefined stays undefined. */
const pct1 = (fraction?: number) => (fraction === undefined ? undefined : Math.round(fraction * 1000) / 10);
// Flags in plain words for the model, so an answer never shows an id like slot_controlled. No digits: a label is wording, and the
// number guard does not read it as data (the thresholds are in src/core/scoring/config.ts and on the page). The page reads the ids from `full`.
const FLAG_LABELS: Record<Flag, string> = {
  cap_binds: "at its legal cap (passengers or gates)",
  cap_near: "close to its legal cap (passengers or gates)",
  slot_controlled: "flights are slot controlled",
  airside_delay: "arrival delays point to the airfield, not the terminal",
  airside_event: "arrival delays look airside only because of a temporary event (flag only)",
  recent_project: "capacity was just added",
  short_runway: "the longest runway is short",
  curfew: "night curfew",
  carrier_concentration: "one airline has most of the seats",
  seasonal: "strongly seasonal traffic",
  cargo_hub: "cargo hub (flag only)",
  small_base: "very few boardings (flag only)",
};
/** Flag ids as the plain words above. An id with no label is passed through as it is. */
export const flagLabels = (ids: string[]): string[] => ids.map((id) => FLAG_LABELS[id as Flag] ?? id);

/** Every number inside a value rounded for the model: it needs 2 decimals, not 15. */
function round(x: unknown): unknown {
  if (typeof x === "number") return round2(x);
  if (Array.isArray(x)) return x.map(round);
  if (x && typeof x === "object") return Object.fromEntries(Object.entries(x).map(([k, v]) => [k, round(v)]));
  return x;
}

/** The assumption lines every ranking carries. */
const RANKING = [
  "The score is a screening tool, not a financial return. No construction cost, gates or non-airline revenue in public data.",
  "Each airport is ranked against airports of the same FAA size class, nationally. Weights and thresholds are my judgement, not backtested.",
  "Each airport has a place inside its hub class nationally under these weights (equal scores share a place), out of the airports of that class that have a score. Scores of different hub classes are not one scale: compare inside a class (the best of each class are listed), and use added boardings for size.",
  "Confidence is how complete the data is, not the chance the investment works. Carrier share uses the operating airline, so regional partners hide some concentration.",
];

const COMPUTED_TABLE = "airport_metrics";
const COMPUTED_CAVEAT = "computed by this project from the FAA boardings, the FAA forecast, T-100 and the on-time data; not a download";

/**
 * The source lines of a result: one per table named, read from table_meta (description, link, data date), with an optional caveat.
 * A table with no row in table_meta is left out.
 */
async function sources(data: DataStore, ...tables: [string, string?][]): Promise<SourceRef[]> {
  const out: SourceRef[] = [];
  const meta = await cachedAll<{ table_name: string; source_url: string; data_through: string; description: string }>(
    data,
    "table_meta",
    "SELECT table_name, source_url, data_through, description FROM table_meta",
  );
  for (const [table, caveat] of tables) {
    const m = meta.find((x) => x.table_name === table);
    if (!m) continue;
    // A table this project computes has no download of its own: the link stored with it is only one of its inputs, so it is not shown as its source.
    const computed = table === COMPUTED_TABLE;
    out.push({
      source: m.description,
      url: computed ? undefined : m.source_url,
      dataThrough: toMonth(m.data_through),
      caveat: caveat ?? (computed ? COMPUTED_CAVEAT : undefined),
    });
  }
  return out;
}

// ---- inputs -----------------------------------------------------------------------------------------
/** One airport as a tool input: a code, or a city name from the alias table. resolveCode turns it into a code. */
const code = z
  .string()
  .trim()
  .min(2)
  .max(40)
  .describe(`IATA code ('SFO'), or one of the city names taken as one airport: ${ALIAS_NAMES}. Any other name: lookup_airport first`);
const MAX_AIRPORTS = 10; // airports in one call
const airportList = z.array(code).min(1).max(MAX_AIRPORTS);

/** Adds a note once: a name given twice ("Bay Area", "Bay Area") is said once. */
const say = (notes: string[], note: string): void => void (notes.includes(note) || notes.push(note));

/**
 * A code, or a city name from the alias table ("Santa Ana" -> SNA, said out loud). Nothing else is guessed: any other text is refused
 * before it gets near SQL, and the model is sent to lookup_airport, which shows every match ("Portland" has two).
 */
function resolveCode(raw: string, notes: string[]): string {
  const alias = aliasOf(raw);
  if (alias) say(notes, `I took ${raw} as ${alias}.`);
  const c = (alias ?? raw).toUpperCase();
  if (!/^[A-Z0-9]{3}$/.test(c))
    throw new ToolError(
      metroOf(raw)
        ? `"${raw}" is a metro area with several airports (${metroOf(raw)!.join(", ")}). Give one of them.`
        : `"${raw}" is not an airport code, and not a city name taken as one airport (${ALIAS_NAMES}). Find the code with lookup_airport.`,
    );
  return c;
}
/** A list of airports: each one resolved, a metro area ("Bay Area") opened into its airports (said out loud), and nothing twice. */
function resolveCodes(list: string[], notes: string[]): string[] {
  const out = list.flatMap((raw) => {
    const metro = metroOf(raw);
    if (metro) say(notes, `${raw} taken as its commercial airports ${metro.join(", ")}.`);
    return metro ?? [resolveCode(raw, notes)];
  });
  const unique = [...new Set(out)];
  if (unique.length > MAX_AIRPORTS) throw new ToolError(`that is ${unique.length} airports; give at most ${MAX_AIRPORTS}`);
  return unique;
}
/** The metrics row of an airport. An airport without metrics is a ToolError the model can read. */
const find = (rows: MetricsRow[], c: string) => {
  const a = rows.find((r) => r.iata === c);
  if (!a) throw new ToolError(`${c} is not one of the ${rows.length} hub airports with metrics (FAA hub class L, M, S or N).`);
  return a;
};

/** The inputs scoreAirport reads (raw values, percentiles, seed facts), so a browser can re-score with other weights. */
const metricsOf = (m: MetricsRow): AirportMetrics => ({
  iata: m.iata,
  hub: m.hub,
  pct: m.pct,
  facts: m.facts,
  unverified: m.unverified,
  enpl: m.enpl,
  addedEnplanements: m.addedEnplanements,
  cagr19: m.cagr19,
  cagr2y: m.cagr2y,
  tafCagr: m.tafCagr,
  loadFactor: m.loadFactor,
  upgauge: m.upgauge,
  peakRatio: m.peakRatio,
  topShare: m.topShare,
  arrDelayRate: m.arrDelayRate,
  nasPerArr: m.nasPerArr,
  monthsOutsideEvent: m.monthsOutsideEvent,
  arrDelayRateOutsideEvent: m.arrDelayRateOutsideEvent,
  nasPerArrOutsideEvent: m.nasPerArrOutsideEvent,
  maxRunwayFt: m.maxRunwayFt,
  peakMonthFactor: m.peakMonthFactor,
  cargoShare: m.cargoShare,
});

// ---- score_airports ---------------------------------------------------------------------------------
const share = z.number().min(0).max(1);
/**
 * Custom weights: any of the five shares, each from 0 to 1; an unknown name is refused.
 * Also refused: weights that, once normalised, leave all four measured parts at 0 (only the size prior would be left).
 */
const weightsInput = z
  .object({ growth: share, pressure: share, scale: share, mix: share, size: share })
  .partial()
  .strict()
  .refine((w) => {
    const used = normaliseWeights(w);
    return (["growth", "pressure", "scale", "mix"] as const).some((k) => used[k] > 0);
  }, "at least one of growth, pressure, scale, mix must be above 0");

const TOP_PER_CLASS = 5; // nationwide: rows per hub class sent to the model
const REGIONAL_ROWS = 30; // region, state or airports filter: most rows sent to the model
const NATIONAL_ROWS = 15; // nationwide, not sorted by score: the first rows in that order
const TOP_LIST = 3; // topByClass: terminal opportunities listed per hub class

/** The fields of a ranking row that topByClass and prizeNote read. */
interface Candidate {
  iata: string;
  hub: string;
  score: number | null;
  verdict: string;
  type: string;
  classRank?: number;
  addedBoardingsTo2035?: number;
}
const byScore = <R extends Candidate>(rows: R[]) => [...rows].filter((r) => r.score !== null).sort((a, b) => b.score! - a.score!); // stable: ties keep their order
const terminal = (r: Candidate) => r.type === "terminal";

/** When the result mixes hub classes: the best terminal opportunities of each class, since a score only compares inside a class. */
function topByClass(rows: Candidate[]) {
  const hubs = [...new Set(rows.map((r) => r.hub))].sort((a, b) => hubRank(a) - hubRank(b));
  if (hubs.length < 2) return undefined;
  return hubs.map((hub) => ({
    hub,
    hubName: HUB_NAMES[hubRank(hub)],
    top: byScore(rows.filter((r) => r.hub === hub && terminal(r)))
      .slice(0, TOP_LIST)
      .map(({ iata, score, verdict, classRank, addedBoardingsTo2035 }) => ({ iata, score, verdict, classRank, addedBoardingsTo2035 })),
  }));
}

/** One sentence on size: the score leader's forecast gain next to the largest gain in the list. A score is not a size. */
function prizeNote(rows: Candidate[]): string | undefined {
  const leader = byScore(rows.filter(terminal))[0];
  const withGain = rows.filter((r) => r.addedBoardingsTo2035 !== undefined);
  if (!leader || leader.addedBoardingsTo2035 === undefined || withGain.length < 2) return undefined;
  const biggest = withGain.reduce((a, b) => (b.addedBoardingsTo2035! > a.addedBoardingsTo2035! ? b : a));
  // signed: a forecast can fall, and "+-391" must never be written
  const n = (r: Candidate) => `${r.addedBoardingsTo2035! > 0 ? "+" : ""}${r.addedBoardingsTo2035!.toLocaleString("en-US")}`;
  if (biggest.addedBoardingsTo2035! <= 0)
    return `${leader.iata} leads on score (${leader.score}), but no airport in this list is forecast to add boardings by 2035 (${leader.iata}: ${n(leader)}).`;
  if (biggest.iata === leader.iata)
    return `${leader.iata} leads on score (${leader.score}) and also has the largest forecast gain in this list: ${n(leader)} boardings by 2035.`;
  return (
    `${leader.iata} leads on score (${leader.score}); its absolute prize is smaller: ${n(leader)} boardings by 2035 vs ${biggest.iata} ${n(biggest)}, the largest in this list ` +
    `(${biggest.iata}: ${biggest.score === null ? "not ranked" : `score ${biggest.score}`}, ${biggest.verdict}). A score ranks an airport inside its hub class; it does not measure size.`
  );
}

/**
 * Rows for the model. Sorted by score: a filter (region, state, airports), or a nationwide list of at most 30, sends the first 30 rows
 * grouped by hub class; a longer nationwide list sends the top 5 of each hub class, plus every airport that is not a terminal
 * opportunity (those do not count toward the 5). Any other sort: the first rows in that order, so "busiest" is the true top.
 */
function rowsForModel<R extends { hub: string; type: string }>(rows: R[], national: boolean, sortBy: string): R[] {
  const byClass = [...rows].sort((a, b) => hubRank(a.hub) - hubRank(b.hub)); // sort is stable
  if (sortBy !== "score") return rows.slice(0, national ? NATIONAL_ROWS : REGIONAL_ROWS); // in the asked order: "fastest growing" is the true top
  if (!national || rows.length <= REGIONAL_ROWS) return byClass.slice(0, REGIONAL_ROWS); // "all large hubs" fits, so the model can filter the whole class
  const shown: R[] = [];
  const perClass: Record<string, number> = {};
  for (const r of byClass) {
    if (r.type !== "terminal") {
      shown.push(r); // rejects are always shown
    } else if ((perClass[r.hub] ?? 0) < TOP_PER_CLASS) {
      perClass[r.hub] = (perClass[r.hub] ?? 0) + 1;
      shown.push(r);
    }
  }
  return shown;
}

/**
 * score_airports: the ranking. It filters the hub airports (a region, a state, a metro area or a list; small hubs and larger when
 * there is no filter), scores them with the default or the given weights, and sorts them. The model gets a short copy
 * (see rowsForModel); `full` keeps every row with the inputs, for the page and the CLI. The place inside the hub class is
 * always national, whatever the filter. A named airport without metrics refuses the whole call.
 */
export const scoreAirports = defineTool({
  name: "score_airports",
  description:
    "Rank US hub airports as terminal-investment candidates: each row has a score 0-100 with a range, a confidence, a verdict, flags and added boardings to 2035. " +
    "A score compares an airport with its own hub class only (classRank of classSize); mixed results carry topByClass (the best of each class) and prizeNote (the leader's added boardings next to the largest in the list). " +
    "Rows also have growth (boardings 2019-2025, compound, per year), load factor (2025) and the share of departures delayed (15+ minutes, last 12 months): filter or compare the rows on these yourself. " +
    `Filter by region, state (2 letters) or airports[] (max ${MAX_AIRPORTS}). Regions: a Census division or region ('new-england', 'midwest', 'northeast', 'south', 'west'), ` +
    "'southeast', 'west coast', 'pacific northwest', or a metro area (" +
    `${METRO_NAMES}); the result says which states or airports were used, ` +
    "and `scope` how many airports are shown out of how many. " +
    "With a filter it returns every airport (up to 30). With no filter it ranks the nation, small hubs and larger: the top 5 of each hub class " +
    "plus every airport that is not a terminal opportunity, or every airport when 30 or fewer match (minHub 'L': all large hubs). " +
    "sortBy: 'enplanements' = the busiest, 'growth2019' = the fastest growing since 2019 (past growth), 'addedEnplanements' = the largest forecast added boardings to 2035 (a forecast, not past growth); " +
    "these return the first 15 rows nationwide, 30 with a filter. " +
    `weights: shares of 1 (defaults ${Object.entries(WEIGHTS)
      .map(([k, x]) => `${k} ${x}`)
      .join(", ")}; 'growth twice as heavily' is twice its default share). ` +
    "A share you give is kept (growth 0.5 stays 50%) and the others are scaled to fill the rest; the result's weightsPct are the shares applied.",
  schema: z
    .object({
      region: z.string().trim().max(40).optional(),
      state: z.string().trim().length(2).optional(),
      airports: airportList.optional(),
      minHub: z.enum(["L", "M", "S", "N"]).optional().describe("smallest FAA hub class to include"),
      weights: weightsInput.optional(),
      sortBy: z.enum(SORT_NAMES).default("score"),
    })
    .strict(),
  async run({ region, state, airports, minHub, weights, sortBy }, { data }) {
    const notes: string[] = [];
    let states: string[] | undefined;
    if (region && state) throw new ToolError("give a region or a state, not both");
    const metro = region ? metroOf(region) : undefined;
    if (metro && airports) throw new ToolError("give a metro area or an airports list, not both");
    if (metro) notes.push(`${region} taken as its commercial airports ${metro.join(", ")}.`);
    if (region && !metro) {
      states = statesOf(region);
      if (!states)
        throw new ToolError(
          `unknown region "${region}". Supported: ${Object.keys(REGIONS).join(", ")}, a 2-letter state, or the metro areas ${METRO_NAMES}. Any other metro area is not supported: ask the user which airports or which state they mean.`,
        );
      notes.push(
        `Region ${regionKey(region)} = the states ${states.join(", ")}${isInformalRegion(region) ? " (a common reading; it is not an official Census region)" : ""}.`,
      );
    }
    if (state) {
      states = [state.toUpperCase()];
      if (!Object.values(REGIONS).some((s) => s.includes(states![0]!)))
        throw new ToolError(`"${state}" is not a US state or territory code`);
    }
    const wanted = metro ?? (airports && resolveCodes(airports, notes));
    const national = !states && !wanted;
    const floor = hubRank(minHub ?? (national ? "S" : "N"));
    if (national && !minHub) notes.push("A nationwide ranking shows small hubs and larger; ask for smaller classes if needed.");

    const all = await loadMetrics(data);
    for (const c of wanted ?? []) find(all, c); // every named airport must have metrics, or the whole call is refused
    const subset = all.filter(
      (r) => hubRank(r.hub) <= floor && (!states || states.includes(r.state ?? "")) && (!wanted || wanted.includes(r.iata)),
    );
    if (!subset.length) throw new ToolError("no hub airports match these filters");

    const w = normaliseWeights(weights ?? {});
    const byIata = new Map(subset.map((s) => [s.iata, s]));
    const inClass = classRanks(rankAirports(all, { weights: w })); // the place inside the hub class is national, whatever the filter
    const scored = rankAirports(subset, { weights: w, sortBy: sortBy === "growth2019" ? "score" : sortBy });
    // Past growth is sorted here: the sort is stable, so equal or missing growth keeps the score order, and missing growth goes last.
    if (sortBy === "growth2019")
      scored.sort((a, b) => (byIata.get(b.iata)?.cagr19 ?? -Infinity) - (byIata.get(a.iata)?.cagr19 ?? -Infinity));
    const ranked = scored.map((r) => ({ ...r, name: byIata.get(r.iata)?.name }));
    const line = (r: (typeof ranked)[number]) => ({
      iata: r.iata,
      name: r.name,
      hub: r.hub,
      ...inClass.get(r.iata), // classRank, classSize (absent when the airport has no score)
      score: r.score,
      range: r.low === undefined ? null : `${r.low}-${r.high}`,
      confidence: round2(r.confidence),
      verdict: r.verdict,
      type: r.opportunityType,
      flags: r.flags,
      reported: r.reported,
      boardings2025: r.enpl,
      addedBoardingsTo2035: r.addedEnplanements,
      parts: round(r.subs),
    });
    // Extra fields for the page's score breakdown and live re-ranking: kept out of the model's copy.
    const lines = ranked.map(line);
    const detail = (r: (typeof ranked)[number], l: (typeof lines)[number]) => {
      const m = byIata.get(r.iata)!;
      return { ...l, base: r.base, multiplier: r.multiplier, rule: r.rule, subs: r.subs, lat: m.lat, lon: m.lon, metrics: metricsOf(m) };
    };
    const full = {
      rows: ranked.map((r, i) => detail(r, lines[i]!)),
      sortBy,
      topByClass: topByClass(lines),
      prizeNote: prizeNote(lines),
      weights: w,
      minHub: "LMSN"[floor],
      filter: { region: metro ? undefined : region, state, airports: wanted }, // a metro area is kept as its airports
    };
    const shown = rowsForModel(lines, national, sortBy);
    if (shown.length < lines.length)
      notes.push(
        national
          ? (sortBy === "score"
              ? `The model view has the top ${TOP_PER_CLASS} airports of each hub class plus every airport that is not a terminal opportunity`
              : `The model view has the first ${shown.length} airports in this order`) + `; the page table shows all ${lines.length}.`
          : `The model view has the first ${shown.length} of ${lines.length} airports; the page table shows all.`,
      );
    // The model's copy carries shares as whole percents (confidencePct 100, weightsPct 30), never as fractions: the number guard does not read
    // an exact 1 as 100%, and "100% confidence" must be a number the tool returned. The page and the CLI read `full`, which keeps fractions.
    const pct = (fraction: number) => Math.round(fraction * 100);
    // One line the answer must repeat when it is a subset: how many airports the model sees, out of how many, under which filter.
    const where = wanted
      ? `the airports ${wanted.join(", ")}`
      : region
        ? `the ${regionKey(region).replaceAll("-", " ")} region`
        : states
          ? `the state ${states[0]}`
          : "the whole nation";
    const classes =
      floor === hubRank("N")
        ? "every hub class"
        : `${HUB_NAMES.slice(0, floor + 1).join(" and ")} hubs only${minHub ? "" : " (the default: non-hub airports are left out)"}`;
    const custom =
      weights && Object.keys(weights).length
        ? [
            `Weights changed by request: ${JSON.stringify(round(w))}. A share asked for is kept as given and the others are scaled to fill the rest; shares that sum to 1 or more are scaled to sum 1 and the others get 0.`,
          ]
        : [];
    const forModel = {
      scope: `Showing ${shown.length} of ${lines.length} airports: ${where}, ${classes}.`,
      rows: shown.map(({ confidence, flags, reported, ...l }) => {
        const m = byIata.get(l.iata)!;
        return {
          ...l,
          flags: flagLabels(flags),
          reported: flagLabels(reported),
          confidencePct: pct(confidence),
          growthSince2019PctPerYear: pct1(m.cagr19),
          loadFactorPct: pct1(m.loadFactor),
          departuresDelayedPct: m.depDelayPct,
        };
      }),
      topByClass: full.topByClass,
      prizeNote: full.prizeNote,
      seedCoverage: seedCoverage(), // the counts in the hand-made-list line below, as data: the answer may quote them
      rowsShown: shown.length,
      rowsTotal: ranked.length,
      sortBy,
      minHub: full.minHub,
      weightsPct: Object.fromEntries(Object.entries(w).map(([k, x]) => [k, pct(x)])), // the shares applied: a tool result, so the answer may quote them
      // with changed weights the defaults go along, so "from 30% to 60%" is two numbers the tool returned
      ...(custom.length && { defaultWeightsPct: Object.fromEntries(Object.entries(WEIGHTS).map(([k, x]) => [k, pct(x)])) }),
    };
    return result(
      forModel,
      full,
      [...BASE, ...RANKING, seedCoverageLine(), ...custom, ...notes],
      await sources(data, ["enplanements_cy"], ["taf_year", "FAA forecast; fiscal years"], ["t100_carrier_year"], ["airport_metrics"]),
    );
  },
});

// ---- get_delay_stats --------------------------------------------------------------------------------
const PAIRS_MAX_AIRPORTS = 5; // 10 pairs; a longer list would spend more tokens on pairs than on the airports themselves
/**
 * get_delay_stats: for each airport the 12-month delay figures, the congestion index and the seed-list notes.
 * Ties, and for 2 to 5 airports the gaps between every two, are computed here, so the model never subtracts.
 */
export const getDelayStats = defineTool({
  name: "get_delay_stats",
  description:
    `Delay and congestion for 1-${MAX_AIRPORTS} airports (a metro area such as 'Bay Area' counts as its airports) over the last 12 months (${OTP_WINDOW_LABEL}; not for one month): flights 15+ min late, cancellations, taxi-out, ` +
    "NAS delay minutes per arrival, a congestion index (indexOutOf100, large and medium hubs only; peerHubs is how many hubs it was compared with, not its scale), " +
    "`context` notes (caps, curfews, slots, projects; each verified or reported), `ties` (delay rates too close to rank) and `temporaryEvent` (a known one-off event, like a runway closure, inflates the window). " +
    `With 2-${PAIRS_MAX_AIRPORTS} airports, \`pairs\` has the gap between every two of them, already subtracted: departures late and arrivals late in percentage points, ` +
    "the congestion index in points, each with `tie` and `higher` (the airport with the higher value; null on a tie). Quote these gaps: no calculate call is needed. " +
    "A pair's `temporaryEvent` lists the airports whose delay figures a one-off event inflates: say so next to that gap.",
  schema: z.object({ airports: airportList }).strict(),
  async run({ airports }, { data }) {
    const notes: string[] = [];
    const list = resolveCodes(airports, notes);
    const all = await loadMetrics(data);
    const full = await Promise.all(
      list.map(async (c) => {
        const a = find(all, c);
        return { name: a.name, hub: a.hub, ...(await delayStats(data, c)), congestion: congestion(all, c), context: a.notes ?? [] };
      }),
    );
    const ties = delayTies(full, DELAY_TIE_POINTS);
    // No `pairs` field at all when there is nothing to compare (one airport) or too much (more than PAIRS_MAX_AIRPORTS).
    const pairs = full.length >= 2 && full.length <= PAIRS_MAX_AIRPORTS ? { pairs: delayPairs(full, DELAY_TIE_POINTS) } : {};
    // tiePoints is data, not only a sentence in the assumptions: the answer may then say "under 0.5 percentage points" and pass the number guard.
    // The gaps in `pairs` are data for the same reason: "0.02 points apart" is a number the tool returned, so no calculate step is needed for it.
    // The model's copy names the index by its scale: "index 78" next to "peerCount 65" was read as "78 out of 65 hubs".
    const forModel = full.map(({ congestion: { index, peerCount, ...rest }, ...a }) => ({
      ...a,
      congestion: { indexOutOf100: index, peerHubs: peerCount, ...rest },
    }));
    return result(
      { airports: round(forModel), ties, ...pairs, tiePoints: DELAY_TIE_POINTS },
      { airports: full, ties, ...pairs },
      [...BASE, NOTES.delayTie, NOTES.delayRate, NOTES.congestionIndex, ...notes],
      await sources(data, ["delay_12m"], ["airport_metrics"]),
    );
  },
});

// ---- get_route_mix ----------------------------------------------------------------------------------
/** get_route_mix: the long-haul share of one airport at one threshold, with the shares at the other thresholds next to it. */
export const getRouteMix = defineTool({
  name: "get_route_mix",
  description:
    `Long-haul share of an airport's scheduled passenger departures (default: ${LONG_HAUL_MI} miles or more, ${DATA_YEAR}, domestic + international). ` +
    "Also returns the 2,000 / 2,500 / 3,000 mile shares, the passenger-weighted share, the share with all-cargo and charter flights included, and the top long-haul destinations.",
  schema: z
    .object({
      airport: code,
      thresholdMi: z.number().int().min(500).max(5000).multipleOf(500).default(LONG_HAUL_MI),
      year: z.union([z.literal(DATA_YEAR - 1), z.literal(DATA_YEAR)]).default(DATA_YEAR),
    })
    .strict(),
  async run({ airport, thresholdMi, year }, { data }) {
    const notes: string[] = [];
    const c = resolveCode(airport, notes);
    const r = await longHaulShare(data, c, year, thresholdMi);
    if (!r) throw new ToolError(`no scheduled passenger departures for ${c} in ${year}`);
    const noDestinations = r.topDestinations.length
      ? []
      : [
          year === DATA_YEAR
            ? `No scheduled passenger destination at ${thresholdMi.toLocaleString("en-US")}+ miles in ${year}, so no top destinations are listed.`
            : `Top destinations exist for ${DATA_YEAR} only, so none are listed for ${year}.`,
        ];
    return result(
      r,
      r,
      [
        ...BASE,
        ...notes,
        ...noDestinations,
        `Long-haul = a non-stop segment of ${thresholdMi.toLocaleString("en-US")}+ statute miles, scheduled passenger flights (domestic + international), ${year}. Other definitions give a very different share, so three thresholds are shown.`,
        "T-100 counts segments, not itineraries: connecting passengers are not visible. The share with cargo counts every T-100 class: scheduled passenger plus all-cargo (scheduled and non-scheduled) and non-scheduled passenger charters; every other figure is scheduled passenger only.",
      ],
      await sources(data, ["t100_distance_band", "Counts by distance band"], ["t100_route_year"]),
    );
  },
});

// ---- get_unmet_demand_proxies -----------------------------------------------------------------------
/**
 * get_unmet_demand_proxies: the four proxies of one airport (unmetDemand.ts), with the airport's flags under the default weights
 * and its seed-list notes.
 */
export const getUnmetDemandProxies = defineTool({
  name: "get_unmet_demand_proxies",
  description:
    "Evidence for unmet demand at one airport: gap to its size-class peers since 2019 (an upper bound), load factor and months of 85%+ full planes, " +
    "flights and seats vs 2019, arrival delays by month, and the flags that may explain it. Demand cannot be observed, so this gives a range, never one number.",
  schema: z.object({ airport: code }).strict(),
  async run({ airport }, { data }) {
    const notes: string[] = [];
    const c = resolveCode(airport, notes);
    const all = await loadMetrics(data);
    const a = find(all, c);
    const u = await unmetDemand(data, all, c);
    const s = scoreAirport(a);
    const full = { ...u, name: a.name, flags: s.flags, reported: s.reported, notes: a.notes ?? [] };
    return result(
      { ...full, flags: flagLabels(s.flags), reported: flagLabels(s.reported) },
      full,
      [...BASE, NOTES.unmetBound, NOTES.unmetFlags, ...(u?.delay.temporaryEvent ? [NOTES.temporaryEvent] : []), ...notes],
      await sources(data, ["airport_metrics"], ["t100_airport_month"], ["otp_airport_month"]),
    );
  },
});
