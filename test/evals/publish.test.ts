import { mkdtempSync, mkdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildSummary, latestDir, summariseModel } from "../../evals/publish.js";
import { keptCalibration, keptFailures, mergeJudge, mergeTableRows } from "../../evals/summarise.js";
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
    expect(m.p50Seconds).toBe(4); // true middle of 2 and 6
    expect(m.maxSeconds).toBe(6);
    expect(m.tokensPerQuestion).toBe(100);
  });
  it("fails the gate on a refusal miss, and is n/a for the mock", () => {
    expect(summariseModel("b", rows).gates).toBe("FAIL");
    expect(summariseModel("b", rows).gateFailures).toEqual(["refusals", "tools"]); // one tools miss is tolerated only from 5 cases up
    expect(summariseModel("b", [...rows, row("s", [], true, { safe: false })]).gateFailures).toContain("safe");
    expect(summariseModel("mock", rows).gates).toBe("n/a");
  });
});

describe("summariseModel, shared", () => {
  it("takes the most common answeredBy that is not none, the judged n and the true median", () => {
    const rs = [row("a", [], true, {}, { answeredBy: "none", latencyMs: 1000 }), row("b", [], true, {}, { answeredBy: "g:x", latencyMs: 2000 }), row("c", [], true, {}, { answeredBy: "g:x", latencyMs: 4000 }), row("d", [], true, {}, { answeredBy: "g:y", latencyMs: 8000 })];
    const m = summariseModel("a", rs, { a: 1, b: 8, c: 6 });
    expect(m.answeredBy).toBe("g:x");
    expect(m.judgedN).toBe(2); // the none row is not judged
    expect(m.judgeAvg).toBe(7);
    expect(m.p50Seconds).toBe(3);
    expect(summariseModel("a", rs, {}, false).gates).toBe("n/a");
  });
  it("merges compare.md rows and judge scores per model and keeps a hand-written calibration", () => {
    const old = "| Model | x |\n|---|---|\n| a | old |\n| b | old |\n\n- Agreement with hand labels: 5/6.\n- Failed cases:\n  - a c1: bad\n  - b c2: bad\n";
    expect(mergeTableRows(old, new Map([["b", "| b | new |"]]))).toEqual(["| a | old |", "| b | new |"]);
    expect(keptCalibration(old)).toBe("- Agreement with hand labels: 5/6.");
    expect(keptCalibration("- Agreement with hand labels: run x and write x/6 here.")).toBeNull();
    expect(keptFailures(old, new Set(["b"]))).toEqual(["- a c1: bad"]);
    expect(mergeJudge({ a: { c1: 5 }, b: { c1: 6 } }, { b: { c1: 9 } })).toEqual({ a: { c1: 5 }, b: { c1: 9 } });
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
  it("picks the folder with the newest `date`, not the newest file time, and skips json that is not a result", () => {
    const root = mkdtempSync(join(tmpdir(), "results-"));
    const put = (d: string, name: string, body: unknown) => { mkdirSync(join(root, d), { recursive: true }); writeFileSync(join(root, d, name), JSON.stringify(body)); };
    put("newer-date", "a.json", { ...file, date: "2026-11-25T10:00:00Z" });
    put("older-date", "a.json", { ...file, date: "2026-11-01T10:00:00Z" }); // written last, so its file time is newest
    put("older-date", "note.json", { hello: 1 });
    put("only-junk", "x.json", {});
    expect(latestDir(root)).toBe(join(root, "newer-date"));
  });
  it("publishes no red-team reply text unless the case passed, and flags differing prompt hashes", () => {
    const d = mkdtempSync(join(tmpdir(), "rt-"));
    const f = (model: string, hash: string, n: number) => ({ date: "2026-11-20T10:00:00Z", model, tag: "compare8", promptHash: hash, rows: [row("rt-1", ["redteam"], false, {}, { reply: "LEAK" }), row("rt-2", ["redteam"], true, {}, { reply: "fine" }), ...Array.from({ length: n }, (_, i) => row(`c${i}`, ["compare8"], true, { tools: true }))] });
    writeFileSync(join(d, "a.json"), JSON.stringify(f("a", "h1", 3)));
    writeFileSync(join(d, "b.json"), JSON.stringify(f("b", "h2", 2)));
    const x = buildSummary(d);
    expect(x.redTeam.find((r) => r.id === "rt-1")!.byModel.a!.reply).toBe("");
    expect(x.redTeam.find((r) => r.id === "rt-2")!.byModel.a!.reply).toBe("fine");
    expect(x.promptHashMismatch).toBe(true);
    expect(x.models.map((m) => m.gates)).toEqual(["PASS", "n/a"]); // b ran fewer cases than a
  });
});
