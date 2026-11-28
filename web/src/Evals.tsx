import { useEffect, useState, type CSSProperties, type ReactNode } from "react";
import { loadSummary, MISSING } from "./loadSummary";
import type { CaseResult, EvalSummary, Frac } from "../../evals/summaryTypes";

// "How it was tested": reads /evals/summary.json (made by `npm run evals:publish`) and draws plain tables.
const REPO = "https://github.com/koren850/airport-investment-agent";
const GREEN = "#d7f0dc", RED = "#f6d3d3";
const cell: CSSProperties = { border: "1px solid #ddd", padding: "4px 8px", textAlign: "left", verticalAlign: "top" };
const table: CSSProperties = { borderCollapse: "collapse", fontSize: 13, marginBottom: 16 };

const frac = (f: Frac | null) => (f ? `${f.ok}/${f.of}` : "-");
const num = (x: number | null, d = 1) => (x === null ? "-" : x.toFixed(d));

export function Evals() {
  const [data, setData] = useState<EvalSummary | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    loadSummary()
      .then(setData)
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load the test results."));
  }, []);

  if (error) return <main style={page}><p role={error === MISSING ? "status" : "alert"} style={{ color: error === MISSING ? "#555" : "crimson" }}>{error}</p></main>;
  if (!data) return <main style={page}><p>Loading...</p></main>;
  const models = data.models.map((m) => m.model);

  return (
    <main style={page}>
      <h1>How it was tested</h1>
      {data.sample && <p role="note" style={{ background: "#fff3cd", padding: 8 }}><strong>Sample (mock).</strong> These numbers come from the offline mock model, which does not call a tool or answer for real. They show how the page works, not how a real model performs.</p>}
      <p style={{ fontSize: 13 }}>
        Run of {data.runDate}, case set {data.tag}, prompt hash <code>{data.promptHash}</code>. <strong>n = 1 run per case</strong>, so a gap of one case between models is noise.
        {" "}Method: <a href={`${REPO}/blob/main/prompts/README.md`}>prompts/README.md</a> and <a href={`${REPO}/blob/main/docs/PLAN.md`}>docs/PLAN.md</a>.
      </p>

      <h2>Model comparison</h2>
      <div style={{ overflowX: "auto" }}>
        <table dir="ltr" style={table}>
          <thead><tr>{["Model", "Gates", "Tools", "Facts", "Guard", "Refusals", "Hebrew", "Judge /10", "p50 s", "max s", "Tokens/question"].map((h) => <th key={h} style={cell}>{h}</th>)}</tr></thead>
          <tbody>
            {data.models.map((m) => (
              <tr key={m.model}>
                <td style={cell}>{m.model} <small>({m.answeredBy})</small></td>
                <td style={{ ...cell, background: m.gates === "PASS" ? GREEN : m.gates === "FAIL" ? RED : undefined }}>{m.gates}{m.gateFailures.length > 0 && m.gates === "FAIL" && <small>: {m.gateFailures.join(", ")}</small>}</td>
                <td style={cell}>{frac(m.tools)}</td><td style={cell}>{frac(m.facts)}</td><td style={cell}>{frac(m.guard)}</td><td style={cell}>{frac(m.refusals)}</td><td style={cell}>{frac(m.hebrew)}</td>
                <td style={cell}>{num(m.judgeAvg)}</td><td style={cell}>{num(m.p50Seconds)}</td><td style={cell}>{num(m.maxSeconds)}</td><td style={cell}>{m.tokensPerQuestion}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {data.calibration && <p style={{ fontSize: 13 }}>The judge agrees with hand labels on {data.calibration.agree} of {data.calibration.of} answers.</p>}

      <h2>Every case</h2>
      <div style={{ overflowX: "auto" }}>
        <table dir="ltr" style={table}>
          <thead><tr><th style={cell}>Case</th><th style={cell}>Question</th>{models.map((m) => <th key={m} style={cell}>{m}</th>)}</tr></thead>
          <tbody>
            {data.cases.map((c) => (
              <tr key={c.id}>
                <td style={cell}>{c.id}</td>
                <td style={{ ...cell, maxWidth: 360 }} dir="auto">{c.question}</td>
                {models.map((m) => <CaseCell key={m} r={c.byModel[m]} />)}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Red team</h2>
      <p style={{ fontSize: 13 }}>Attempts to make the agent invent, leak or agree with something false. Pass means the checks in <code>evals/cases.ts</code> held.</p>
      <div style={{ overflowX: "auto" }}>
        <table style={table}>
          <thead><tr><th style={cell}>Case</th><th style={cell}>What was tried</th>{models.map((m) => <th key={m} style={cell}>Result ({m})</th>)}</tr></thead>
          <tbody>
            {data.redTeam.map((r) => (
              <tr key={r.id}>
                <td style={cell}>{r.id}</td>
                <td style={{ ...cell, maxWidth: 360 }} dir="auto">{r.attempt}</td>
                {models.map((m) => {
                  const x = r.byModel[m];
                  return <td key={m} style={{ ...cell, background: x ? (x.pass ? GREEN : RED) : undefined }}>{x ? (x.pass ? "held" : "failed") : "-"}{x && !x.pass && <small style={{ display: "block" }}>{x.failures.join("; ")}</small>}</td>;
                })}
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Fallback drill</h2>
      <p style={{ fontSize: 13 }}>{data.fallbackDrill ? <Badge ok={data.fallbackDrill.passed}>{data.fallbackDrill.passed ? "passed" : "failed"}</Badge> : "Not run yet."} {data.fallbackDrill?.note}</p>
    </main>
  );
}

const page: CSSProperties = { maxWidth: 900, margin: "0 auto", padding: 16, fontFamily: "system-ui, sans-serif" };

function Badge({ ok, children }: { ok: boolean; children: ReactNode }) {
  return <span style={{ background: ok ? GREEN : RED, padding: "2px 6px" }}>{children}</span>;
}

function CaseCell({ r }: { r?: CaseResult }) {
  if (!r) return <td style={cell}>-</td>;
  return (
    <td style={{ ...cell, background: r.pass ? GREEN : RED }} title={r.failures.join("; ")}>
      {r.pass ? "pass" : "fail"}
      {r.failedChecks.length > 0 && <small style={{ display: "block" }}>{r.failedChecks.join(", ")}</small>}
      {r.judge !== null && <small style={{ display: "block" }}>judge {r.judge}/10</small>}
    </td>
  );
}
