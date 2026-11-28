// Eval cases: scripted conversations + what must happen.
// Checks are on BEHAVIOUR (which tools ran, what the answer contains), not exact wording.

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
