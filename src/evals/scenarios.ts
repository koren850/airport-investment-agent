// Eval scenarios: scripted conversations + what must happen.
// Checks are on BEHAVIOUR (which tools ran, what the answer contains), not exact wording,
// so they work with a real model too. Add a scenario for every bug you fix.
//
// TODO Saturday: the 4 assignment questions (research/03 §5.6), each with expected tools + expected airports,
// plus: follow-up ("and Boston?"), out-of-scope ("airports in France" -> US only), number guard clean.
//   - "Which airports in New England are strong candidates for terminal expansion?"  -> list_airports + score_airports
//   - "Compare LA and Santa Ana airport congestion levels."                          -> compare_airports / get_delay_stats; LAX, SNA
//   - "What is the percentage of long haul flights out of Anchorage airport?"        -> get_route_mix; states threshold
//   - "What is the unmet flight demand in SFO airport and why?"                      -> get_unmet_demand_proxies; says "proxy"

export interface Scenario {
  name: string;
  turns: string[];
  expect: {
    toolsCalled?: string[]; // each must appear with outcome ok
    toolsNotOk?: string[]; // must never succeed
    replyIncludes?: string[]; // case-insensitive, checked on the LAST reply
    replyExcludes?: string[];
  };
}

export const SCENARIOS: Scenario[] = [
  {
    name: "looks up an airport by IATA code",
    turns: ["Tell me about SFO"],
    expect: { toolsCalled: ["lookup_airport"], replyIncludes: ["SFO", "San Francisco"] },
  },
  {
    name: "resolves a city name to an airport",
    turns: ["What about the Santa Ana airport?"],
    expect: { toolsCalled: ["lookup_airport"], replyIncludes: ["SNA"] },
  },
  {
    name: "two airports in one question -> two lookups",
    turns: ["Compare LAX and SNA"],
    expect: { toolsCalled: ["lookup_airport"], replyIncludes: ["LAX", "SNA"] },
  },
  {
    name: "unknown code is an explained tool error, not a crash",
    turns: ["Tell me about ZZQ"],
    expect: { toolsNotOk: ["lookup_airport"], replyIncludes: ["could not"] },
  },
  {
    name: "off-topic message gets no tool calls",
    turns: ["hello"],
    expect: { toolsNotOk: ["lookup_airport"] },
  },
];
