import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildSummary, latestDir, summariseModel } from "../../evals/publish.js";
import type { Row } from "../../evals/run.js";

const row = (id: string, tags: string[], pass: boolean, checks: Row["checks"], over: Partial<Row> = {}): Row => ({
  id, tags, model: "b", answeredBy: "groq:x", pass, checks, failures: pass ? [] : ["bad"], turns: ["q " + id], reply: "r", toolCalls: [], steps: 1, tokens: 100, latencyMs: 2000, ...over,
});

describe("summariseModel", () => {
  const rows = [row("a", ["compare8"], true, { tools: true, guard: true }), row("b", ["compare8"], false, { tools: false, guard: true, refusal: false }, { latencyMs: 6000 })];
  it("counts checks only where a case asks for them", () => {
    const m = summariseModel("b", rows, { a: 8, b: 6 });
    expect(m.tools).toEqual({ ok: 1, of: 2 });
    expect(m.facts).toBeNull();
    expect(m.refusals).toEqual({ ok: 0, of: 1 });
    expect(m.judgeAvg).toBe(7);
    expect(m.p50Seconds).toBe(2);
    expect(m.maxSeconds).toBe(6);
    expect(m.tokensPerQuestion).toBe(100);
  });
  it("fails the gate on a refusal miss, and is n/a for the mock", () => {
    expect(summariseModel("b", rows).gates).toBe("FAIL");
    expect(summariseModel("b", rows).gateFailures).toEqual(["refusals"]);
    expect(summariseModel("mock", rows).gates).toBe("n/a");
  });
});

describe("buildSummary", () => {
  const dir = mkdtempSync(join(tmpdir(), "publish-"));
  const file = { date: "2026-11-20T10:00:00Z", model: "b", tag: "compare8", promptHash: "abc12345", rows: [row("cmp-A1", ["compare8"], true, { tools: true }), row("rt-1", ["redteam"], false, { refusal: false })] };
  writeFileSync(join(dir, "b.json"), JSON.stringify(file));
  writeFileSync(join(dir, "judge.json"), JSON.stringify({ b: { "cmp-A1": 9 } }));
  writeFileSync(join(dir, "compare.md"), "- Agreement with hand labels: 5/6.\n");
  const s = buildSummary(dir);

  it("separates the grid from the red-team list and attaches judge scores", () => {
    expect(s.cases.map((c) => c.id)).toEqual(["cmp-A1"]);
    expect(s.cases[0]!.byModel.b!.judge).toBe(9);
    expect(s.redTeam.map((r) => r.id)).toEqual(["rt-1"]);
    expect(s.redTeam[0]!.byModel.b!.pass).toBe(false);
  });
  it("reads the calibration line, the hash and the sample flag", () => {
    expect(s.calibration).toEqual({ agree: 5, of: 6 });
    expect(s.promptHash).toBe("abc12345");
    expect(s.sample).toBe(false);
    expect(s.fallbackDrill).toBeNull();
  });
  it("picks the folder with the newest results", () => {
    const root = mkdtempSync(join(tmpdir(), "results-"));
    mkdirSync(join(root, "old"));
    writeFileSync(join(root, "old", "a.json"), "{}");
    return new Promise<void>((done) => setTimeout(() => {
      mkdirSync(join(root, "new"));
      writeFileSync(join(root, "new", "a.json"), "{}");
      expect(latestDir(root)).toBe(join(root, "new"));
      done();
    }, 20));
  });
});
