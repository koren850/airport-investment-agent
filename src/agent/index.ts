import type { LlmProvider } from "../llm/provider.js";
import { Agent } from "./agent.js";
import { buildSystemPrompt } from "./prompt.js";
import { airportTools } from "../tools/airportTools.js";

/** The airport investment agent: system prompt + airport tools on top of the generic loop. */
export function createAirportAgent(provider: LlmProvider): { agent: Agent } {
  return { agent: new Agent(provider, { system: buildSystemPrompt(), tools: airportTools(), maxSteps: 8 }) };
}
