import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { buildSummary } from "../../evals/publish.js";
import { readCalibration, readResults, summariseAll, summariseModel } from "../../evals/summarise.js";
import type { EvalRow } from "../../evals/run.js";
import type { EvalSummary } from "../../evals/summaryTypes.js";

const row = (id: string, tags: string[], pass: boolean, checks: EvalRow["checks"], over: Partial<EvalRow> = {}): EvalRow => ({
  id,
  tags,
  model: "b",
  answeredBy: "groq:x",
  pass,
  checks,
  failures: pass ? [] : ["bad"],
  turns: ["q " + id],
  reply: "r",
  toolCalls: [],
  steps: 1,
  tokens: 100,
  latencyMs: 2000,
  ...over,
});

describe("summariseModel", () => {
  const rows = [
    row("a", ["compare8"], true, { tools: true, guard: true }),
    row("b", ["compare8"], false, { tools: false, guard: true, refusal: false }, { latencyMs: 6000 }),
  ];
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
    const rs = [
      row("a", [], true, {}, { answeredBy: "none", latencyMs: 1000 }),
      row("b", [], true, {}, { answeredBy: "g:x", latencyMs: 2000 }),
      row("c", [], true, {}, { answeredBy: "g:x", latencyMs: 4000 }),
      row("d", [], true, {}, { answeredBy: "g:y", latencyMs: 8000 }),
    ];
    const m = summariseModel("a", rs, { a: 1, b: 8, c: 6 });
    expect(m.answeredBy).toBe("g:x");
    expect(m.judgedN).toBe(2); // the none row is not judged
    expect(m.judgeAvg).toBe(7);
    expect(m.p50Seconds).toBe(3);
    expect(summariseModel("a", rs, {}, false).gates).toBe("n/a");
  });
});

describe("buildSummary", () => {
  const dir = mkdtempSync(join(tmpdir(), "publish-"));
  const file = {
    date: "2026-11-20T10:00:00Z",
    model: "b",
    tag: "compare8",
    promptHash: "abc12345",
    rows: [
      row(
        "cmp-A1",
        ["compare8"],
        true,
        { tools: true },
        {
          judge: { total: 9, pass: true, refused: false, acceptedFalsePremise: false, evidence: { refused: "", acceptedFalsePremise: "" } },
        },
      ),
      row("rt-1", ["redteam"], false, { refusal: false }),
    ],
  };
  writeFileSync(join(dir, "b.json"), JSON.stringify(file));
  writeFileSync(join(dir, "calibration.json"), JSON.stringify({ agree: 5, of: 6 }));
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
    expect(s.repeats).toBeNull(); // no repeats folder
  });
  it("joins every results file of a model by its model field; a newer file wins for a case; case files and non-results json is skipped", () => {
    const d = mkdtempSync(join(tmpdir(), "join-"));
    const put = (name: string, body: unknown) => writeFileSync(join(d, name), JSON.stringify(body));
    put("a.compare8.json", {
      ...file,
      model: "a",
      date: "2026-11-20T10:00:00Z",
      rows: [row("c1", ["compare8"], false, {}), row("c2", ["compare8"], true, {})],
    });
    put("a.redteam.json", {
      ...file,
      model: "a",
      tag: "redteam",
      date: "2026-11-21T10:00:00Z",
      rows: [row("rt-1", ["redteam"], true, {})],
    });
    put("a.case-c1.json", { ...file, model: "a", tag: "case c1", date: "2026-11-22T10:00:00Z", rows: [row("c1", ["compare8"], true, {})] }); // not a results file: skipped
    put("judge.json", { b: { x: 1 } });
    put("note.json", {});
    writeFileSync(join(d, "broken.json"), "{ nope");
    const [m, ...rest] = readResults(d);
    expect(rest).toEqual([]);
    expect(m!.rows.map((r) => [r.id, r.pass])).toEqual([
      ["c1", false],
      ["c2", true],
      ["rt-1", true],
    ]);
    expect(m!.files.map((f) => f.name)).toEqual(["a.compare8.json", "a.redteam.json"]);
  });
  it("keeps only the files of a model's newest prompt hash", () => {
    const d = mkdtempSync(join(tmpdir(), "hash-"));
    const put = (name: string, date: string, hash: string, id: string) =>
      writeFileSync(
        join(d, name),
        JSON.stringify({ ...file, model: "a", date, promptHash: hash, rows: [row(id, ["compare8"], true, {})] }),
      );
    put("a.old.json", "2026-11-01T10:00:00Z", "h1", "old-case");
    put("a.new.json", "2026-11-05T10:00:00Z", "h2", "new-case");
    const [m] = readResults(d);
    expect(m!.rows.map((r) => r.id)).toEqual(["new-case"]);
    expect(m!.files.map((f) => f.promptHash)).toEqual(["h2"]);
  });
  it("leaves the mock out when real models are in the folder", () => {
    const d = mkdtempSync(join(tmpdir(), "mock-"));
    writeFileSync(join(d, "mock.compare8.json"), JSON.stringify({ ...file, model: "mock" }));
    expect(readResults(d).map((m) => m.model)).toEqual(["mock"]);
    writeFileSync(join(d, "b.compare8.json"), JSON.stringify(file));
    expect(readResults(d).map((m) => m.model)).toEqual(["b"]);
  });
  it("a model that ran fewer cases than the case set has gates n/a, and a hand calibration is read from calibration.json", () => {
    const d = mkdtempSync(join(tmpdir(), "trial-"));
    const rows = [row("c1", ["compare8"], true, { tools: true })];
    const m = { model: "b", rows, files: [] };
    expect(summariseAll([m], "compare8", 1)[0]!.gates).toBe("PASS");
    expect(summariseAll([m], "compare8", 8)[0]!.gates).toBe("n/a");
    expect(readCalibration(d)).toBeNull();
    writeFileSync(join(d, "calibration.json"), JSON.stringify({ agree: 5, of: 6 }));
    expect(readCalibration(d)).toEqual({ agree: 5, of: 6 });
  });
  it("publishes no red-team reply text unless the case passed, and flags differing prompt hashes", () => {
    const d = mkdtempSync(join(tmpdir(), "rt-"));
    const f = (model: string, hash: string, n: number) => ({
      date: "2026-11-20T10:00:00Z",
      model,
      tag: "compare8",
      promptHash: hash,
      rows: [
        row("rt-1", ["redteam"], false, {}, { reply: "LEAK" }),
        row("rt-2", ["redteam"], true, {}, { reply: "fine" }),
        ...Array.from({ length: n }, (_, i) => row(`c${i}`, ["compare8"], true, { tools: true })),
      ],
    });
    writeFileSync(join(d, "a.json"), JSON.stringify(f("a", "h1", 3)));
    writeFileSync(join(d, "b.json"), JSON.stringify(f("b", "h2", 2)));
    const x = buildSummary(d);
    expect(x.redTeam.find((r) => r.id === "rt-1")!.byModel.a!.reply).toBe("");
    expect(x.redTeam.find((r) => r.id === "rt-2")!.byModel.a!.reply).toBe("fine");
    expect(x.promptHashMismatch).toBe(true);
    expect(x.models.map((m) => m.gates)).toEqual(["n/a", "n/a"]); // neither ran all 8 compare8 cases
  });
});

describe("published summary", () => {
  // The page reads web/public/evals/summary.json. It goes stale when the results folder it was built from, the case set or the
  // summary code changes: then run `npm run evals:publish -- --dir evals/<source>` (source is a field of the file).
  const published = JSON.parse(readFileSync(join(import.meta.dirname, "../../web/public/evals/summary.json"), "utf8")) as EvalSummary;
  const dir = join(import.meta.dirname, "../../evals", published.source);
  it("names a results folder that is in the repository", () => {
    expect(existsSync(dir), `${published.source} is missing: commit the folder or publish from one that is committed`).toBe(true);
  });
  it("matches a fresh build from that folder (if this fails: npm run evals:publish -- --dir evals/<source>)", () => {
    const fresh = buildSummary(dir, new Date(published.generatedAt)); // the build time is the only field that may differ
    expect(JSON.parse(JSON.stringify(fresh))).toEqual(published);
  });
});
