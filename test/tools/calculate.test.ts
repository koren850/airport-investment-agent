import { describe, expect, it } from "vitest";
import { calculate } from "../../src/core/tools/calculate.js";
import type { DataStore } from "../../src/core/data/store.js";

const data = {} as DataStore; // calculate never reads the database
type Input = Parameters<typeof calculate.run>[0];
const calc = async (a: number, op: Input["op"], b: number, known?: number[]) =>
  ((await calculate.run({ a, op, b }, { data, known: known && (() => new Set(known)) })) as { result: number }).result;

describe("calculate", () => {
  it("every op", async () => {
    expect(await calc(7, "add", 5)).toBe(12);
    expect(await calc(7, "subtract", 5)).toBe(2);
    expect(await calc(7, "multiply", 5)).toBe(35);
    expect(await calc(7, "divide", 5)).toBe(1.4);
    expect(await calc(20, "percent_of", 50)).toBe(10);
    expect(await calc(437_108, "share", 1_724_149)).toBe(25.35); // Bangor in the top two of New England: a percent, not 7.5 billion
    expect(await calc(50, "percent_change", 75)).toBe(50);
    expect(await calc(21_021_153, "add_percent", 20)).toBe(25_225_384);
    expect(await calc(200, "add_percent", -20)).toBe(160);
  });

  it("rounds to whole numbers from 100 up and to 4 significant digits below", async () => {
    expect(await calc(21_021_153, "divide", 7)).toBe(3_003_022);
    expect(await calc(1_200_000, "divide", 400_000_000)).toBe(0.003);
    expect(await calc(2, "divide", 3)).toBe(0.6667);
    expect(await calc(21_021_153, "percent_change", 21_090_721)).toBe(0.3309);
  });

  it("refuses a result that is not a number or too large to be exact", async () => {
    await expect(calc(1, "divide", 0)).rejects.toThrow(/division by zero/);
    await expect(calc(0, "percent_change", 5)).rejects.toThrow(/not a number/);
    await expect(calc(1e10, "multiply", 1e10)).rejects.toThrow(/too large/);
  });

  it("inside the agent, refuses an operand that is not a known number (the sign does not matter)", async () => {
    expect(await calc(21_021_153, "add_percent", -20, [21_021_153, 20])).toBe(16_816_922);
    await expect(calc(40_000_000, "add_percent", 20, [21_021_153, 20])).rejects.toThrow(/40000000 is not a number from the question/);
    await expect(calc(1, "add", 2, [])).rejects.toThrow(/1 and 2 is not/);
  });

  it("the schema rejects an unknown op and a text operand", () => {
    expect(calculate.schema.safeParse({ a: 1, op: "power", b: 2 }).success).toBe(false);
    expect(calculate.schema.safeParse({ a: "1", op: "add", b: 2 }).success).toBe(false);
  });
});
