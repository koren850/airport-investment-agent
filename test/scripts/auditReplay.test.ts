import { describe, expect, it } from "vitest";
import { compareRow, type CliAnswer, type PulledRow } from "../../scripts/auditReplay.js";

// The replay check of `npm run audit:pull -- --replay`: only the tool output of the local run is compared, never the mock's text.
const row = (over: Partial<PulledRow> = {}): PulledRow => ({
  id: 1,
  ts: "2026-11-30T09:00:00.000Z",
  email: "r@example.com",
  question: "How big is SFO?",
  tools: "lookup_airport",
  answer: "SFO boarded 26.3M passengers in 2025.",
  answered_by: "gemini:gemini-3.8-flash",
  history_len: 0,
  ...over,
});
const replay: CliAnswer = {
  toolCalls: [{ name: "lookup_airport", outcome: "ok" }],
  toolResults: [
    {
      name: "lookup_airport",
      input: { query: "SFO" },
      result: { matches: [{ iata: "SFO", enpl_2025: 26251850 }], full: { rows: [{ x: 999_999 }] } },
    },
  ],
};

describe("audit replay", () => {
  it("match: every number of the logged answer is in the local tool output (rounded the way the answer rounds)", () => {
    expect(compareRow(row(), replay)).toMatchObject({ status: "match", notInToolOutput: [], replayTools: ["lookup_airport"] });
  });

  it("differs: the same tools ran here and a number of the answer is not in their output", () => {
    const r = compareRow(row({ answer: "SFO boarded 31,000,000 passengers." }), replay);
    expect(r).toMatchObject({ status: "differs", notInToolOutput: ["31,000,000"] });
  });

  it("not_comparable: the live model called a tool the mock did not, so a missing number proves nothing", () => {
    const r = compareRow(row({ tools: "lookup_airport,get_delay_stats", answer: "23.4% of arrivals were late." }), replay);
    expect(r).toMatchObject({ status: "not_comparable", notInToolOutput: ["23.4%"], liveTools: ["get_delay_stats", "lookup_airport"] });
    expect(r.note).toContain("get_delay_stats");
  });

  it("numbers the reader typed count, and `full` (never shown to the model) does not", () => {
    expect(compareRow(row({ question: "Is 40% a lot for SFO?", answer: "40% is high." }), replay).status).toBe("match");
    expect(compareRow(row({ answer: "It has 999,999 of them." }), replay).status).toBe("differs");
  });

  it("skipped: a row with no stored answer, a follow-up (its history is not stored), or no CLI result", () => {
    expect(compareRow(row({ answer: null }), replay).status).toBe("skipped");
    expect(compareRow(row({ history_len: 2 }), replay)).toMatchObject({
      status: "skipped",
      note: expect.stringContaining("2 earlier turns"),
    });
    expect(compareRow(row(), undefined).status).toBe("skipped");
  });
});
