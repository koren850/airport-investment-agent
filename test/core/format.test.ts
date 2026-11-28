import { describe, expect, it } from "vitest";
import { groupDigits } from "../../src/core/format.js";

describe("groupDigits", () => {
  it("adds thousands separators to counts", () => {
    expect(groupDigits("BOS had 21021153 boardings and 103055 more are forecast.")).toBe(
      "BOS had 21,021,153 boardings and 103,055 more are forecast.",
    );
    expect(groupDigits("a 7200 ft runway, $500000000")).toBe("a 7,200 ft runway, $500,000,000");
  });

  it("leaves years, decimals, grouped numbers, codes and links alone", () => {
    for (const text of [
      "CY2025 and 2019-2025, Oct 2025 - Sep 2026",
      "82.3456% and 0.00312",
      "30,792,806 boardings",
      "https://example.com/files/12345/report?id=67890#12345",
      "runway 28L, flight AA12345, 22:00-07:00",
    ])
      expect(groupDigits(text), text).toBe(text);
  });
});
