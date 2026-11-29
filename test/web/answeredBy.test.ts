import { describe, expect, it } from "vitest";
import { answeredBy } from "../../web/src/answeredBy.js";

describe("answeredBy", () => {
  it("names the model that succeeded, not the provider", () => {
    expect(answeredBy("gemini", [{ model: "gemini:gemini-3.8-flash", outcome: "ok" }])).toEqual({
      name: "Gemini 3.8 Flash",
      backup: false,
    });
  });
  it("marks the backup when an earlier model failed or was resting", () => {
    const tries = [
      { model: "gemini:gemini-3.8-flash", outcome: "rate_limit" },
      { model: "gemini:gemini-3.5-flash-lite", outcome: "ok" },
    ];
    expect(answeredBy("gemini", tries)).toEqual({ name: "Gemini 3.5 Flash-Lite", backup: true });
    expect(answeredBy("gemini", [{ ...tries[0]!, outcome: "resting" }, tries[1]!]).backup).toBe(true);
  });
  it("has no name in data mode, even after failed attempts", () => {
    expect(answeredBy("none", [{ model: "gemini:gemini-3.8-flash", outcome: "unverified" }])).toEqual({ name: null, backup: false });
  });
  it("falls back to the raw id for an unknown model or no ok attempt", () => {
    expect(answeredBy("mock", [{ model: "mock:e2e-fixture", outcome: "ok" }]).name).toBe("e2e-fixture");
    expect(answeredBy("gemini", []).name).toBe("gemini");
  });
});
