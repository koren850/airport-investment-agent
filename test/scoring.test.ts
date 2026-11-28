import { describe, it } from "vitest";

// TODO SATURDAY: turn each todo into a real test as you write src/scoring/* and src/agent/numberGuard.ts.
// Use small hand-made AirportMetrics fixtures (pure functions, no DB), so the reasons are obvious.

describe("scoreAirport (src/scoring/score.ts)", () => {
  it.todo("DEFAULT_WEIGHTS sum to 1");
  it.todo("monotonic: raising one input (e.g. load factor) never lowers the score");
  it.todo("missing inputs renormalise weights and lower confidence; no NaN when growth is excluded (small base)");
  it.todo("confidence < 0.5 -> score null and verdict 'Insufficient data - not ranked'");
  it.todo("SNA-like airport (cap utilisation >= 0.95, curfew, 5,700 ft runway) gets cap + curfew + runway flags and is not 'Strong'");
  it.todo("SFO-like airport (delay pct >= 80, low terminal pressure) gets the airside flag -> 'Not a terminal play'");
  it.todo("cargo-dominated airport (ANC-like) is excluded: 'Out of scope'");
  it.todo("recently expanded airport (project <= 3 years) gets x0.7");
  it.todo("percentiles are computed within hub class only (an S airport is never compared with BOS)");
  it.todo("weightSensitivity reports rank changes for +/-10 pts per weight");
});

describe("longHaulShare (src/scoring/longHaul.ts)", () => {
  it.todo("ANC 2024 domestic class F at >= 2,000 mi = 12.0% (matches research/01 worked example)");
  it.todo("including cargo classes raises the share (answer must state the scope)");
});

describe("numberGuard (src/agent/numberGuard.ts)", () => {
  it.todo("catches an invented number that is not in any tool output");
  it.todo("accepts rounding (12.04 -> 12.0), % vs fraction (0.12 -> 12%), and 21.0M for 21,021,153");
  it.todo("allows years and small ranks");
});
