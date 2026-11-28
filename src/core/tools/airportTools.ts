import { z } from "zod";
import { defineTool, ToolError, type SourceRef, type ToolDef } from "../agent/tools.js";
import { SEED_CONTEXT } from "../data/context.js";
import { loadMetrics, type MetricsRow } from "../data/metrics.js";
import { REGIONS, statesOf } from "../data/regions.js";
import type { DataStore } from "../data/store.js";
import { LONG_HAUL_MI, NOW_YEAR, WEIGHTS } from "../scoring/config.js";
import { congestion, delayStats } from "../scoring/congestion.js";
import { longHaulShare } from "../scoring/longHaul.js";
import { normaliseWeights, rankAirports, scoreAirport } from "../scoring/score.js";
import { unmetDemand } from "../scoring/unmetDemand.js";
import { ALIASES, lookupAirport } from "./lookupAirport.js";

/** All tools the agent gets. */
export function airportTools(): ToolDef[] {
  return [lookupAirport, scoreAirports, getDelayStats, getRouteMix, getUnmetDemandProxies] as ToolDef[];
}

// Every result: a short copy for the model, the full result (kept for the table and the number check), assumptions, sources.
// The agent sends everything except `full` to the model.
const result = (forModel: object, full: object, assumptions: string[], sources: SourceRef[]) => ({ ...forModel, assumptions, sources, full });

/** Numbers rounded for the model: it needs 2 decimals, not 15. */
const round = (x: unknown): unknown =>
  typeof x === "number" ? Math.round(x * 100) / 100 : Array.isArray(x) ? x.map(round) : x && typeof x === "object" ? Object.fromEntries(Object.entries(x).map(([k, v]) => [k, round(v)])) : x;

// The lines every answer must be able to state (data dates, scope)
const BASE = [
  "Data dates: FAA boardings CY2025; T-100 flights CY2025; on-time data Oct 2025 - Sep 2026; FAA forecast issued Mar 2026 (fiscal years).",
  "US airports only, passenger terminals only. Enplanements are boardings, about half of 'total passengers'.",
];
const RANKING = [
  "The score is a screening tool, not a financial return. No construction cost, gates or non-airline revenue in public data.",
  "Each airport is ranked against airports of the same FAA size class, nationally. Weights and thresholds are my judgement, not backtested.",
  "Confidence is how complete the data is, not the chance the investment works. Carrier share uses the operating airline, so regional partners hide some concentration.",
];
const seedLine = () =>
  `Caps, curfews and recent projects come from a hand-made list of ${new Set(SEED_CONTEXT.map((r) => r.iata)).size} airports (${[...new Set(SEED_CONTEXT.map((r) => r.iata))].join(", ")}); ` +
  `rows marked unverified are shown as "reported" and do not change a score. An airport not on the list may still have such a limit.`;

async function sources(data: DataStore, ...tables: [string, string?][]): Promise<SourceRef[]> {
  const out: SourceRef[] = [];
  for (const [table, caveat] of tables) {
    const m = (await data.all<{ source_url: string; data_through: string; description: string }>("SELECT source_url, data_through, description FROM table_meta WHERE table_name = ?", [table]))[0];
    if (m) out.push({ source: m.description, url: m.source_url, dataThrough: m.data_through, caveat });
  }
  return out;
}

// ---- inputs -----------------------------------------------------------------------------------------
const code = z.string().trim().min(2).max(4).describe("IATA code like 'SFO' (or a name like 'LA' that maps to one airport)");
const codes = (max: number) => z.array(code).min(1).max(max);

/** "LA" -> LAX (said out loud); anything that is not 3 letters/digits is refused before it gets near SQL. */
function resolveCodes(list: string[], notes: string[]): string[] {
  return list.map((raw) => {
    const alias = ALIASES[raw.toLowerCase()];
    if (alias) notes.push(`I took ${raw} as ${alias}.`);
    const c = (alias ?? raw).toUpperCase();
    if (!/^[A-Z0-9]{3}$/.test(c)) throw new ToolError(`"${raw}" is not an airport code. Use a 3-letter IATA code (find one with lookup_airport).`);
    return c;
  });
}
const find = (rows: MetricsRow[], c: string) => {
  const a = rows.find((r) => r.iata === c);
  if (!a) throw new ToolError(`${c} is not one of the ${rows.length} hub airports with metrics (FAA hub class L, M, S or N).`);
  return a;
};

// ---- score_airports ---------------------------------------------------------------------------------
const weightsInput = z.object({ growth: z.number().min(0).max(1), pressure: z.number().min(0).max(1), scale: z.number().min(0).max(1), mix: z.number().min(0).max(1), size: z.number().min(0).max(1) })
  .partial().strict().refine((w) => Object.values({ ...WEIGHTS, ...w }).some((x) => x > 0), "at least one weight must be above 0");

export const scoreAirports = defineTool({
  name: "score_airports",
  description:
    "Rank US hub airports as terminal-investment candidates (score 0-100, range, confidence, verdict, flags, added boardings to 2035). " +
    "Filter by region (Census division or region, e.g. 'new-england'), state (2 letters) or airports[] (max 10). " +
    "With no filter it ranks the nation, medium hubs and up. sortBy 'enplanements' lists the busiest airports. weights overrides growth/pressure/scale/mix/size (re-normalised).",
  schema: z.object({
    region: z.string().trim().max(40).optional(),
    state: z.string().trim().length(2).optional(),
    airports: codes(10).optional(),
    minHub: z.enum(["L", "M", "S", "N"]).optional().describe("smallest FAA hub class to include"),
    weights: weightsInput.optional(),
    sortBy: z.enum(["score", "enplanements", "addedEnplanements"]).default("score"),
  }),
  async run({ region, state, airports, minHub, weights, sortBy }, { data }) {
    const notes: string[] = [];
    let states: string[] | undefined;
    if (region && state) throw new ToolError("give a region or a state, not both");
    if (region) {
      states = statesOf(region);
      if (!states) throw new ToolError(`unknown region "${region}". Supported: ${Object.keys(REGIONS).join(", ")}, or a 2-letter state. Metro areas such as "Bay Area" are not supported: ask the user which state or region they mean.`);
    }
    if (state) {
      states = [state.toUpperCase()];
      if (!Object.values(REGIONS).some((s) => s.includes(states![0]!))) throw new ToolError(`"${state}" is not a US state or territory code`);
    }
    const wanted = airports && resolveCodes(airports, notes);
    const national = !states && !wanted;
    const floor = "LMSN".indexOf(minHub ?? (national ? "S" : "N"));
    if (national && !minHub) notes.push("A nationwide ranking shows medium hubs and larger (minHub = S); ask for smaller classes if needed.");

    const all = await loadMetrics(data);
    if (wanted) wanted.forEach((c) => find(all, c));
    const subset = all.filter((r) => "LMSN".indexOf(r.hub) <= floor && (!states || states.includes(r.state ?? "")) && (!wanted || wanted.includes(r.iata)));
    if (!subset.length) throw new ToolError("no hub airports match these filters");

    const w = normaliseWeights(weights ?? {});
    const ranked = rankAirports(subset, w, NOW_YEAR, sortBy).map((r) => ({ ...r, name: subset.find((s) => s.iata === r.iata)?.name }));
    const line = (r: (typeof ranked)[number]) => ({
      iata: r.iata, name: r.name, hub: r.hub, score: r.score, range: r.low === undefined ? null : `${r.low}-${r.high}`, confidence: Math.round(r.confidence * 100) / 100,
      verdict: r.verdict, type: r.opportunityType, flags: r.flags, reported: r.reported, boardings2025: r.enpl, addedBoardingsTo2035: r.addedEnplanements,
      parts: round(r.subs),
    });
    const full = { rows: ranked.map(line), sortBy, weights: w, minHub: "LMSN"[floor], filter: { region, state, airports: wanted } };
    const forModel = { rows: full.rows.slice(0, 8), rowsTotal: ranked.length, sortBy, minHub: full.minHub, weights: round(w) };
    const custom = weights ? [`Weights changed by request: ${JSON.stringify(round(w))} (re-normalised to sum 1).`] : [];
    return result(forModel, full, [...BASE, ...RANKING, seedLine(), ...custom, ...notes],
      await sources(data, ["enplanements_cy"], ["taf_year", "FAA forecast; fiscal years"], ["t100_carrier_year"], ["airport_metrics"]));
  },
});

// ---- get_delay_stats --------------------------------------------------------------------------------
export const getDelayStats = defineTool({
  name: "get_delay_stats",
  description:
    "Delay and congestion for 1-10 airports over the last 12 months (Oct 2025 - Sep 2026): share of flights 15+ min late, cancellations, taxi-out, " +
    "NAS delay minutes per arrival, a 0-100 congestion index (large and medium hubs only) with its components, and legal limits (cap, curfew) listed separately. Not for one month.",
  schema: z.object({ airports: codes(10) }),
  async run({ airports }, { data }) {
    const notes: string[] = [];
    const list = resolveCodes(airports, notes);
    const all = await loadMetrics(data);
    const full = await Promise.all(list.map(async (c) => {
      const a = find(all, c);
      return { name: a.name, hub: a.hub, ...(await delayStats(data, c)), congestion: congestion(all, c), legalLimits: a.notes ?? [] };
    }));
    return result({ airports: round(full) }, { airports: full }, [
      ...BASE,
      "Delay rate = flights that departed or arrived 15+ minutes late / flights not cancelled. Reporting carriers only; the delay cause cannot separate runway from weather exactly.",
      "The congestion index is operational only (delays, flights per runway, load factor). Caps and curfews are listed next to it, never inside it.",
      ...notes,
    ], await sources(data, ["delay_12m"], ["airport_metrics"]));
  },
});

// ---- get_route_mix ----------------------------------------------------------------------------------
export const getRouteMix = defineTool({
  name: "get_route_mix",
  description:
    `Share of an airport's scheduled passenger departures that are long-haul. Default: ${LONG_HAUL_MI} miles or more, 2025, domestic + international. ` +
    "Always returns 2,000 / 2,500 / 3,000 mile shares, the passenger-weighted share, the share with cargo flights, and top long-haul destinations.",
  schema: z.object({
    airport: code,
    thresholdMi: z.number().int().min(500).max(5000).multipleOf(500).default(LONG_HAUL_MI),
    year: z.union([z.literal(2024), z.literal(2025)]).default(2025),
  }),
  async run({ airport, thresholdMi, year }, { data }) {
    const [c] = resolveCodes([airport], []) as [string];
    const r = await longHaulShare(data, c, year, thresholdMi);
    if (!r) throw new ToolError(`no scheduled passenger departures for ${c} in ${year}`);
    return result(r, r, [
      ...BASE,
      `Long-haul = a non-stop segment of ${thresholdMi.toLocaleString("en-US")}+ statute miles, scheduled passenger flights (domestic + international), ${year}. Other definitions give a very different share, so three thresholds are shown.`,
      "T-100 counts segments, not itineraries: connecting passengers are not visible. Cargo flights are excluded unless 'with cargo' is named.",
    ], await sources(data, ["t100_distance_band", "Counts by 500-mile band"], ["t100_route_year"]));
  },
});

// ---- get_unmet_demand_proxies -----------------------------------------------------------------------
export const getUnmetDemandProxies = defineTool({
  name: "get_unmet_demand_proxies",
  description:
    "Evidence for unmet demand at one airport: gap to its size-class peers since 2019 (an upper bound), load factor and months of 85%+ full planes, " +
    "flights and seats vs 2019, and arrival delays by month, plus the flags that may explain it. Demand cannot be observed, so this gives a range, never one number.",
  schema: z.object({ airport: code }),
  async run({ airport }, { data }) {
    const notes: string[] = [];
    const [c] = resolveCodes([airport], notes) as [string];
    const all = await loadMetrics(data);
    const a = find(all, c);
    const u = await unmetDemand(data, all, c);
    const s = scoreAirport(a);
    const full = { ...u, name: a.name, flags: s.flags, reported: s.reported, notes: a.notes ?? [] };
    return result(round(full) as object, full, [
      ...BASE,
      "Unmet demand cannot be observed. The peer gap is an upper bound: it also contains weak demand, not only missing capacity.",
      "Flags and notes come from the data (delays, runway) and from the hand-made seed list; 'reported' items are not verified.",
      ...notes,
    ], await sources(data, ["airport_metrics"], ["t100_airport_month"], ["otp_airport_month"]));
  },
});
