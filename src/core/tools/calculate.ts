// The calculate tool.

import { z } from "zod";
import { defineTool, ToolError } from "../agent/tools.js";

// Arithmetic as a tool: the model never computes in its head, and the number guard trusts the result because a tool returned it.
// So the guard is not bypassed, both inputs must already be known: a number from the user's question or from an earlier tool result
// of this turn. calculate(99 + 0) cannot make an invented 99 look verified.

/** The operations by name. Except for add and multiply, the order of a and b matters: each line says which is which. */
const OPS = {
  add: (a: number, b: number) => a + b,
  subtract: (a: number, b: number) => a - b,
  multiply: (a: number, b: number) => a * b,
  divide: (a: number, b: number) => a / b,
  share: (a: number, b: number) => (a / b) * 100, // a as a percent of b: the part first, the whole second
  percent_of: (a: number, b: number) => (a / 100) * b, // a percent of b: the percent first, the amount second
  percent_change: (a: number, b: number) => ((b - a) / a) * 100, // from a to b, in percent
  add_percent: (a: number, b: number) => a * (1 + b / 100), // a plus b percent ("20% more than a"); a negative b is "less"
};
type Op = keyof typeof OPS;

/** Whole numbers from 100 up (boardings), 4 significant digits below that (shares, ratios: 0.003 must not become 0). */
const tidy = (x: number): number => (Math.abs(x) >= 100 ? Math.round(x) : Number(x.toPrecision(4)));
const MAX_RESULT = 1e15; // above this a double no longer holds every whole number, so the digits would be noise

/**
 * calculate: one operation on two numbers. Inside the agent, a number that is not in the question or in an earlier tool result
 * of this turn is refused (the sign is ignored). A result that is not finite, or too large to be exact, is refused too.
 */
export const calculate = defineTool({
  name: "calculate",
  description:
    "Arithmetic on two numbers, a and b. op: add (a + b), subtract (a - b), multiply (a x b), divide (a / b); " +
    "share = what percent a is of b ('what share of 400 is 100': a = 100, b = 400 -> 25); " +
    "percent_of = a percent of the amount b ('25% of 400': a = 25, b = 400 -> 100; never for a share); " +
    "percent_change = the change from a to b, in percent; " +
    "add_percent = a plus b percent ('20% less' is b = -20). " +
    "For the share of one airport in a total of several, first add the others up, then call share with that total as b. " +
    "a and b must be numbers from the user's question or from an earlier tool result in this turn: look the numbers up first, then calculate in the next step.",
  schema: z.object({ a: z.number(), op: z.enum(Object.keys(OPS) as [Op, ...Op[]]), b: z.number() }).strict(),
  async run({ a, op, b }, { known }) {
    const unknown = [a, b].filter((x) => known && !known().has(Math.abs(x)));
    if (unknown.length)
      throw new ToolError(
        `${unknown.join(" and ")} is not a number from the question or from an earlier tool result. Look it up with a tool first; never calculate with a number from memory.`,
      );
    const value = OPS[op](a, b);
    if (!Number.isFinite(value)) throw new ToolError("the result is not a number (division by zero?)");
    if (Math.abs(value) > MAX_RESULT) throw new ToolError("the result is too large to be exact");
    return {
      a,
      op,
      b,
      result: tidy(value),
      assumptions: ["Plain arithmetic on numbers already in the question or the tool results. Not a forecast."],
      sources: [],
    };
  },
});
