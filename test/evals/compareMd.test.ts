import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { casesByTag } from "../../evals/cases.js";
import { compareMd, readRuns, repeatsSection } from "../../evals/compareMd.js";
import { runDrill } from "../../evals/drill.js";
import { judgeFor, judgeIdFor } from "../../evals/judge.js";
import { buildSummary } from "../../evals/publish.js";
import type { EvalRow } from "../../evals/run.js";
import { airportTools } from "../../src/core/index.js";
import { MockProvider } from "../../src/core/llm/mock.js";
import { nodeStore } from "../../src/cli/nodeStore.js";

const IDS = casesByTag("compare8").map((c) => c.id);
const verdict = (total: number, by?: string) => ({
  total,
  pass: true,
  refused: false,
  acceptedFalsePremise: false,
  evidence: { refused: "", acceptedFalsePremise: "" },
  ...(by ? { by } : {}),
});
const row = (id: string, over: Partial<EvalRow> = {}): EvalRow => ({
  id,
  tags: ["compare8"],
  model: "a",
  answeredBy: "gemini:x",
  pass: true,
  checks: { guard: true },
  failures: [],
  turns: ["q"],
  reply: "r",
  toolCalls: [],
  steps: 1,
  tokens: 100,
  latencyMs: 2000,
  ...over,
});
/** One results file: every compare8 case, judge score `score`, `seconds` each; `fail` names a case that fails. */
function write(dir: string, model: string, score: number, seconds: number, opts: { fail?: string; by?: string; ids?: string[] } = {}) {
  mkdirSync(dir, { recursive: true });
  const rows = (opts.ids ?? IDS).map((id) =>
    row(id, {
      model,
      latencyMs: seconds * 1000,
      judge: verdict(score, opts.by),
      ...(id === opts.fail ? { pass: false, checks: { guard: false }, failures: ["unverified numbers: 7"] } : {}),
    }),
  );
  writeFileSync(
    join(dir, `${model}.compare8.json`),
    JSON.stringify({ date: "2026-11-28T10:00:00Z", model, tag: "compare8", promptHash: "h1", rows }),
  );
}

describe("compare.md, written from the files of a folder", () => {
  const dir = mkdtempSync(join(tmpdir(), "compare-"));
  write(dir, "a", 8, 6);
  write(dir, "b", 7, 3, { ids: IDS.slice(0, 2), fail: IDS[1]! });
  writeFileSync(join(dir, "calibration.json"), JSON.stringify({ agree: 5, of: 6 }));
  writeFileSync(join(dir, "drill.json"), JSON.stringify({ passed: true, note: "3 of 3 scenarios." }));
  const md = compareMd(dir, "compare8");

  it("has the calibration, the drill and the judge of each model, with no model call", () => {
    expect(md).toContain("- Agreement with hand labels: 5/6.");
    expect(md).toContain("- Fallback drill: passed. 3 of 3 scenarios.");
    // these rows do not name their judge: the cross-family rule says who it was
    expect(md).toContain("groq:openai/gpt-oss-120b judges a; gemini:gemini-3.8-flash judges b. Answers without a judge score: 0.");
  });
  it("says how far an incomplete run got and which gate it already failed", () => {
    expect(md).toContain("| n/a (ran 2 of 8 cases; already failed: guard) |");
    expect(md).toContain(`  - b ${IDS[1]}: unverified numbers: 7`);
    expect(md).not.toContain("Repeated runs");
  });
  it("says 'not run yet' for a folder without a calibration or a drill", () => {
    const bare = mkdtempSync(join(tmpdir(), "compare-bare-"));
    write(bare, "a", 8, 6);
    expect(compareMd(bare, "compare8")).toMatch(/hand labels: not run yet[\s\S]*Fallback drill: not run yet/);
  });
  it("the name of a judge is the judge that is built", () => {
    const env = { GROQ_API_KEY: "k", GEMINI_API_KEY: "k" } as unknown as NodeJS.ProcessEnv;
    for (const by of ["a", "b"] as const) {
      const j = judgeFor(by, undefined, env);
      expect(judgeIdFor(by)).toBe(`${j.name}:${j.model}`);
    }
    expect(judgeIdFor("a", "gemini")).toBe(judgeIdFor("b"));
  });
});

describe("repeated runs", () => {
  const dir = mkdtempSync(join(tmpdir(), "repeats-"));
  write(dir, "a", 8, 6, { by: "groq:j" });
  write(dir, "c", 6, 2, { by: "groq:j" });
  write(join(dir, "repeats/r2"), "a", 9, 8, { by: "groq:j" });
  write(join(dir, "repeats/r2"), "c", 7, 3, { by: "groq:j", fail: IDS[0]! });
  write(join(dir, "repeats/r3"), "a", 7, 7, { by: "groq:j" });
  write(join(dir, "repeats/r3"), "c", 6, 4, { by: "groq:j", ids: IDS.slice(0, 3) }); // incomplete: not a repeat

  it("never joins a repeat into run 1", () => {
    const runs = readRuns(dir);
    expect(runs.map((r) => r.name)).toEqual(["run 1", "r2", "r3"]);
    expect(runs[0]!.models.find((m) => m.model === "a")!.rows.every((r) => r.judge!.total === 8)).toBe(true);
  });
  it("lists each run's numbers, the mean and range of the judge score, p50 and every case", () => {
    const md = repeatsSection(readRuns(dir), "compare8").join("\n");
    expect(md).toContain("## Repeated runs (n = 2 per case)"); // c has two complete runs
    expect(md).toContain(
      "| a | 3 | 8/8, 8/8, 8/8 | PASS, PASS, PASS | -, -, - | 8.0, 9.0, 7.0 | 8.0 (7.0-9.0) | 6.0, 8.0, 7.0 | 7.0 (6.0-8.0) |",
    );
    expect(md).toContain("| c | 2 | 8/8, 7/8 | PASS, FAIL (guard) | -, - | 6.0, 7.0 | 6.5 (6.0-7.0) | 2.0, 3.0 | 2.5 (2.0-3.0) |");
    expect(md).toContain(`| ${IDS[0]} | 3/3 | 8, 9, 7 (8.0) | 1/2 | 6, 7 (6.5) |`);
    expect(md).toContain("groq:j judged a; groq:j judged c. One judge for every model here");
    expect(md).toContain(`  - c r2 ${IDS[0]}: unverified numbers: 7`);
  });
  it("gives the page the same numbers: a value per run, the mean and range of the judge score, p50", () => {
    const s = buildSummary(dir).repeats!;
    expect(s.runs).toEqual(["run 1", "r2", "r3"]);
    expect(s.models.find((m) => m.model === "a")).toEqual({
      model: "a",
      passed: [8, 8, 8].map((ok) => ({ ok, of: 8 })),
      gates: ["PASS", "PASS", "PASS"],
      judge: [8, 9, 7],
      judgeMean: 8,
      judgeMin: 7,
      judgeMax: 9,
      p50Seconds: [6, 8, 7],
      p50AllSeconds: 7,
    });
    expect(s.models.find((m) => m.model === "c")!.passed).toEqual([
      { ok: 8, of: 8 },
      { ok: 7, of: 8 },
    ]);
  });
  it("says so when the models had different judges", () => {
    const mixed = mkdtempSync(join(tmpdir(), "repeats-mixed-"));
    write(mixed, "a", 8, 6, { by: "groq:j" });
    write(mixed, "c", 8, 6, { by: "gemini:j" });
    write(join(mixed, "repeats/r2"), "a", 8, 6, { by: "groq:j" });
    write(join(mixed, "repeats/r2"), "c", 8, 6, { by: "gemini:j" });
    expect(repeatsSection(readRuns(mixed), "compare8").join("\n")).toContain("NOT one judge");
  });
});

describe("the committed compare.md", () => {
  it("is what the files of evals/results/final give (if this fails: npm run compare -- --md-only --out evals/results/final)", () => {
    const dir = join(import.meta.dirname, "../../evals/results/final");
    expect(readFileSync(join(dir, "compare.md"), "utf8")).toBe(compareMd(dir, "compare8") + "\n");
  });
});

describe("fallback drill", () => {
  it("records what the chain did under each fault: fallback, data mode, one retry", async () => {
    const named = (model: string) => ({
      name: "mock",
      model,
      complete: (req: Parameters<MockProvider["complete"]>[0]) => new MockProvider().complete(req),
    });
    const data = nodeStore(join(import.meta.dirname, "../../data/serving.sqlite"));
    const d = await runDrill(
      { providers: [named("one"), named("two")], tools: airportTools(), data },
      "Tell me about SFO",
      new Date("2026-11-28T00:00:00Z"),
    );
    expect(d.scenarios.map((s) => [s.id, s.passed, s.answeredBy])).toEqual([
      ["429-first", true, "mock:two"],
      ["all-fail", true, "none"],
      ["500-once", true, "mock:one"],
    ]);
    expect(d.scenarios[1]!.finish).toBe("data_mode");
    expect(d.scenarios[2]!.retries).toEqual([{ model: "one", after: "server" }]);
    expect(d.passed).toBe(true);
    expect(d.note).toContain("3 of 3 scenarios behaved as designed (2026-11-28");
  });
  it("fails a scenario when the chain does something else", async () => {
    const data = nodeStore(join(import.meta.dirname, "../../data/serving.sqlite"));
    const same = new MockProvider(); // two models with one id: a fault on the first hits both, so nobody is left to fall back to
    const d = await runDrill({ providers: [same, same], tools: airportTools(), data }, "Tell me about SFO");
    expect(d.scenarios[0]!.passed).toBe(false);
    expect(d.passed).toBe(false);
  });
});
