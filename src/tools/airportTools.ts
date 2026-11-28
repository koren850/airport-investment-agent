// TODO SATURDAY: the airport tools. Spec: research/03-stack-llm-ui.md §5.1, data map: research/01-data-sources.md §4.
// Rule for every tool: deterministic, typed input (zod), compact output (Groq gpt-oss has 8K TPM),
// and a `sources: SourceRef[]` array with dataset + data-through date + caveat.
// Resolve regions ("New England" = CT, MA, ME, NH, RI, VT) in CODE, never in the LLM.
//
// Planned tools (name -> data -> what it answers):
//   lookup_airport(query)                    DONE (src/tools/lookupAirport.ts)
//   list_airports(region|states, minHub?)    airport + enplanements_cy -> "airports in New England"
//   get_traffic_stats(code, years)           enplanements_cy (CY), taf_enplanements (FY, history+forecast),
//                                            t100_airport_month (trailing 12 months seats/pax/load factor)
//   get_delay_stats(code, months?)           otp_airport_month -> dep/arr delay %, avg delay, cancel %, cause minutes
//   get_route_mix(code, thresholdMi=3000, includeCargo=false)
//                                            t100_route_year (GEE + FJE) -> long-haul share (Anchorage question),
//                                            show sensitivity at 2,000 / 2,500 / 4,000 mi
//   compare_airports(codes[], metrics[])     side-by-side table (LAX vs SNA congestion)
//   score_airports(codes[] | region, weights?)
//                                            src/scoring/score.ts -> score, range, confidence, sub-scores, flags, verdict
//   get_unmet_demand_proxies(code)           load factor, delay %, seats vs TAF growth, NAS live status -> labelled PROXY
//   get_live_status(code)                    nasstatus.faa.gov/api/airport-events (live, cache 60 s, may be empty)
//   get_airport_context(code)                curated seed file (caps, curfews, recent terminal projects) with sources:
//                                            SNA settlement cap + curfew, SFO runway spacing / 2026 arrival-rate cuts,
//                                            BDL/BTV/BOS recent projects (research/02 §3)

import type { ToolDef } from "../agent/tools.js";
import { lookupAirport } from "./lookupAirport.js";

/** All tools the agent gets. Add each new tool here as it is built. */
export function airportTools(): ToolDef[] {
  return [lookupAirport] as ToolDef[];
}

export function listAirports(): never {
  throw new Error("TODO");
}
export function getTrafficStats(): never {
  throw new Error("TODO");
}
export function getDelayStats(): never {
  throw new Error("TODO");
}
export function getRouteMix(): never {
  throw new Error("TODO");
}
export function compareAirports(): never {
  throw new Error("TODO");
}
export function scoreAirportsTool(): never {
  throw new Error("TODO");
}
export function getUnmetDemandProxies(): never {
  throw new Error("TODO");
}
export function getLiveStatus(): never {
  throw new Error("TODO");
}
