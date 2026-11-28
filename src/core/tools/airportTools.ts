// Spec: MASTER 3.2 (the 5 tools) + 3.4 + 05 C3-C6 / E1-E3
import type { ToolDef } from "../agent/tools.js";
import { lookupAirport } from "./lookupAirport.js";

/** All tools the agent gets. Add each new tool here as it is built. */
export function airportTools(): ToolDef[] {
  return [lookupAirport] as ToolDef[];
}
