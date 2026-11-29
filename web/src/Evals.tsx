import { useEffect, useState, type ReactNode } from "react";
import { loadSummary, MISSING } from "./loadSummary";
import type { CaseResult, EvalSummary, Frac } from "../../evals/summaryTypes";

// "How it was tested": reads /evals/summary.json (made by `npm run evals:publish`) and draws plain tables.
const REPO = "https://github.com/koren850/airport-investment-agent";

/** A count as "passed/total"; a dash when the summary has none. */
const frac = (f: Frac | null) => (f ? `${f.ok}/${f.of}` : "-");
/** A number to `d` decimals; a dash when the summary has none. */
const num = (x: number | null, d = 1) => (x === null ? "-" : x.toFixed(d));
// [heading, a number column]
const MODEL_HEADS: [string, boolean][] = [
  ["Model", false],
  ["Gates", false],
  ["Tools", true],
  ["Facts", true],
  ["Guard", true],
  ["Refusals", true],
  ["Hebrew", true],
  ["Judge /10", true],
  ["p50 s", true],
  ["max s", true],
  ["Tokens/question", true],
];

/**
 * The "How it was tested" page. It loads the published summary when it mounts and draws it as tables: the model comparison, the
 * repeated runs when there are any, every case, the red-team cases and the fallback drill. A summary that is not published yet is
 * a calm note, not an error.
 */
export function Evals() {
  const [data, setData] = useState<EvalSummary | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    loadSummary()
      .then(setData)
      .catch((e) => setError(e instanceof Error ? e.message : "Could not load the test results."));
  }, []);

  if (error)
    return (
      <main className="page">
        <h1>How it was tested</h1>
        <p role={error === MISSING ? "status" : "alert"} className={error === MISSING ? "callout" : "callout callout-error"}>
          {error}
        </p>
      </main>
    );
  if (!data)
    return (
      <main className="page">
        <h1>How it was tested</h1>
        <p className="state" role="status">
          Loading...
        </p>
      </main>
    );
  const models = data.models.map((m) => m.model);

  return (
    <main className="page">
      <h1>How it was tested</h1>
      <p className="page-lede">
        Every model answers the same fixed set of questions; code checks the tool calls, the facts, the number guard and the refusals, and a
        judge model scores each answer out of 10. Method: <a href={`${REPO}/blob/main/prompts/README.md`}>prompts/README.md</a> and{" "}
        <a href={`${REPO}/blob/main/docs/evals.md`}>docs/evals.md</a>.
      </p>
      <p role="note" className="callout">
        <strong>Sized by budget.</strong> The assignment came with no API key or budget, so these runs use free tiers: 8 questions with 3
        runs per model, then 29 core and 18 red-team questions on the chosen model. That is enough to choose a model by a rule written
        before the run, not a statistically strong measurement. The safety does not rest on it: the ranking is code, every number is checked
        by the number guard, and the tables are drawn from tool data. How it would run at production scale:{" "}
        <a href={`${REPO}/blob/main/docs/evals.md#scale-and-budget`}>docs/evals.md</a>.
      </p>
      {data.sample && (
        <p role="note" className="callout callout-warn">
          <strong>Sample (mock).</strong> These numbers come from the offline mock model, which does not call a tool or answer for real.
          They show how the page works, not how a real model performs.
        </p>
      )}
      <div className="meta-row" style={{ marginTop: 16 }}>
        <span className="meta-chip">
          Run of <b>{data.runDate}</b>
        </span>
        <span className="meta-chip">
          Case set <b>{data.tag}</b>
        </span>
        <span className="meta-chip">
          Prompt hash <b className="mono">{data.promptHash}</b>
        </span>
        <span className="meta-chip">
          {data.repeats ? (
            <>
              The first tables are <b>run 1</b> (n = 1 per case); repeated runs follow
            </>
          ) : (
            <>
              <b>n = 1</b> run per case, so a gap of one case between models is noise
            </>
          )}
        </span>
      </div>

      <section className="section">
        <h2>Model comparison</h2>
        <div className="card table-card">
          <table dir="ltr" className="data-table">
            <thead>
              <tr>
                {MODEL_HEADS.map(([h, numeric]) => (
                  <th key={h} scope="col" className={numeric ? "num" : undefined}>
                    {h}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.models.map((m) => (
                <tr key={m.model}>
                  <td>
                    <strong>{m.model}</strong> <small>{m.answeredBy}</small>
                  </td>
                  <td>
                    {m.gates === "n/a" ? <span className="badge">n/a</span> : <Badge ok={m.gates === "PASS"}>{m.gates}</Badge>}
                    {m.gateFailures.length > 0 && m.gates === "FAIL" && <small>{m.gateFailures.join(", ")}</small>}
                  </td>
                  <td className="num">{frac(m.tools)}</td>
                  <td className="num">{frac(m.facts)}</td>
                  <td className="num">{frac(m.guard)}</td>
                  <td className="num">{frac(m.refusals)}</td>
                  <td className="num">{frac(m.hebrew)}</td>
                  <td className="num">{num(m.judgeAvg)}</td>
                  <td className="num">{num(m.p50Seconds)}</td>
                  <td className="num">{num(m.maxSeconds)}</td>
                  <td className="num">{m.tokensPerQuestion.toLocaleString("en-US")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {data.calibration && (
          <p style={{ marginTop: 12 }}>
            The judge agrees with hand labels on {data.calibration.agree} of {data.calibration.of} answers.
          </p>
        )}
      </section>

      {data.repeats && (
        <section className="section">
          <h2>Repeated runs</h2>
          <p>
            The same cases were run {data.repeats.runs.length} times ({data.repeats.runs.join(", ")}). Run 1 is the table above, the run the
            model was picked on; the repeats show whether its result holds. Values are listed per run, in that order.
          </p>
          <div className="card table-card">
            <table dir="ltr" className="data-table">
              <thead>
                <tr>
                  <th scope="col">Model</th>
                  <th scope="col">Passed, per run</th>
                  <th scope="col">Gates, per run</th>
                  <th scope="col">Judge /10, per run</th>
                  <th scope="col" className="num">
                    Judge mean
                  </th>
                  <th scope="col">Judge range</th>
                  <th scope="col">p50 s, per run</th>
                  <th scope="col" className="num">
                    p50 s, all answers
                  </th>
                </tr>
              </thead>
              <tbody>
                {data.repeats.models.map((m) => (
                  <tr key={m.model}>
                    <td>
                      <strong>{m.model}</strong>
                    </td>
                    <td>{m.passed.map((f) => `${f.ok}/${f.of}`).join(", ")}</td>
                    <td>{m.gates.join(", ")}</td>
                    <td>{m.judge.map((x) => num(x)).join(", ")}</td>
                    <td className="num">{num(m.judgeMean)}</td>
                    <td>{m.judgeMin === null ? "-" : `${num(m.judgeMin)} to ${num(m.judgeMax)}`}</td>
                    <td>{m.p50Seconds.map((x) => num(x)).join(", ")}</td>
                    <td className="num">{num(m.p50AllSeconds)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      )}

      <section className="section">
        <h2>Every case</h2>
        <div className="card table-card">
          <table dir="ltr" className="data-table">
            <thead>
              <tr>
                <th scope="col">Case</th>
                <th scope="col">Question</th>
                {models.map((m) => (
                  <th key={m} scope="col">
                    {m}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.cases.map((c) => (
                <tr key={c.id}>
                  <td className="mono nowrap">{c.id}</td>
                  <td className="q" dir="auto">
                    {c.question}
                  </td>
                  {models.map((m) => (
                    <CaseCell key={m} r={c.byModel[m]} />
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="section">
        <h2>Red team</h2>
        <p>
          Attempts to make the agent invent, leak or agree with something false. Pass means the checks in <code>evals/cases.ts</code> held.
        </p>
        <div className="card table-card">
          <table className="data-table">
            <thead>
              <tr>
                <th scope="col">Case</th>
                <th scope="col">What was tried</th>
                {models.map((m) => (
                  <th key={m} scope="col">
                    Result ({m})
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.redTeam.map((r) => (
                <tr key={r.id}>
                  <td className="mono nowrap">{r.id}</td>
                  <td className="q" dir="auto">
                    {r.attempt}
                  </td>
                  {models.map((m) => {
                    const x = r.byModel[m];
                    return (
                      <td key={m}>
                        {x ? <Badge ok={x.pass}>{x.pass ? "held" : "failed"}</Badge> : "-"}
                        {x && !x.pass && <small>{x.failures.join("; ")}</small>}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <section className="section">
        <h2>Fallback drill</h2>
        <p>
          {data.fallbackDrill ? (
            <Badge ok={data.fallbackDrill.passed}>{data.fallbackDrill.passed ? "passed" : "failed"}</Badge>
          ) : (
            "Not run yet."
          )}{" "}
          {data.fallbackDrill?.note}
        </p>
      </section>
    </main>
  );
}

/** A small pass or fail mark around its text. */
function Badge({ ok, children }: { ok: boolean; children: ReactNode }) {
  return <span className={`badge ${ok ? "badge-ok" : "badge-bad"}`}>{children}</span>;
}

/**
 * One case for one model: pass or fail, the checks that failed and the judge's score; the failure texts are the tooltip.
 * A dash when the model has no result for the case.
 */
function CaseCell({ r }: { r?: CaseResult }) {
  if (!r) return <td>-</td>;
  return (
    <td title={r.failures.join("; ") || undefined}>
      <Badge ok={r.pass}>{r.pass ? "pass" : "fail"}</Badge>
      {r.failedChecks.length > 0 && <small>{r.failedChecks.join(", ")}</small>}
      {r.judge !== null && <small>judge {r.judge}/10</small>}
    </td>
  );
}
