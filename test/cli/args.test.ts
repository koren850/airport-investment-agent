import { describe, expect, it } from "vitest";
import { readArgs, USAGE } from "../../src/cli/args.js";
import { signed } from "../../src/cli/commands/score.js";

describe("score table", () => {
  it("a falling forecast is printed with a minus, not as + -1,825", () => {
    expect([signed(103055), signed(-1825), signed(0)]).toEqual(["+103,055", "-1,825", "+0"]);
  });
});

describe("command line arguments", () => {
  it("--help and -h ask for the usage text, with or without a command", () => {
    expect(readArgs(["--help"])).toEqual({ kind: "help" });
    expect(readArgs(["-h"])).toEqual({ kind: "help" });
    expect(readArgs(["score", "--region", "new-england", "--help"])).toEqual({ kind: "help" });
    expect(USAGE).toContain("--help");
  });

  it("an unknown flag is reported, not thrown", () => {
    const r = readArgs(["ask", "hello", "--nope"]);
    expect(r.kind).toBe("bad");
    expect(r.kind === "bad" && r.message).toMatch(/--nope/);
  });

  it("a flag without its value is reported, not thrown", () => {
    expect(readArgs(["ask", "hello", "--model"]).kind).toBe("bad");
  });

  it("a normal command line comes back as positionals and values", () => {
    const r = readArgs(["ask", "Tell me about SFO", "--model", "mock", "--trace"]);
    expect(r).toMatchObject({ kind: "run", positionals: ["ask", "Tell me about SFO"], values: { model: "mock", trace: true } });
  });
});
