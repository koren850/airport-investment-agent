import { useEffect, useState } from "react";

// #/admin: the audit log of reviewer questions and answers. Plain tables, refreshed every 30 s. The server refuses anyone but the admin.
// Rows written before migration 0002 have null in the answer fields.
/** One question in the audit log, as /api/admin/audit sends it. */
interface AuditRow {
  id: number;
  ts: string;
  email: string;
  question: string;
  lang: string;
  model: string;
  latency_ms: number;
  outcome: string;
  steps: number;
  tools: string;
  answer: string | null;
  answered_by: string | null;
  guard: string | null; // JSON {result, flagged, misplaced?}
  attempts: string | null; // JSON [{model, ms, tokens, outcome}]
  history_len: number | null;
}
/** The parsed `guard` column of a row. */
interface Guard {
  result: string;
  flagged: string[];
}
/** One try of one model, from the `attempts` column. */
interface Attempt {
  model: string;
  ms: number;
  tokens: number;
  outcome: string;
}
/** A JSON column as a value; null for an old row or text that is not JSON. */
function parsed<T>(text: string | null): T | null {
  try {
    return text ? (JSON.parse(text) as T) : null;
  } catch {
    return null;
  }
}
/** How many questions one person asked, and when the last one was. */
interface Count {
  email: string;
  n: number;
  last: string;
}
// [heading, a number column]
const HEADS: [string, boolean][] = [
  ["Time", false],
  ["Email", false],
  ["Question and answer", false],
  ["Lang", false],
  ["Answered by", false],
  ["Guard", false],
  ["Attempts", false],
  ["ms", true],
  ["Outcome", false],
  ["Steps", true],
  ["Tools", false],
];

/**
 * The audit log page. It loads the log when it opens and every 30 seconds after, for everyone or for the one email picked. A failed
 * load shows its error and keeps the last rows on screen; a 403 from the server reads "Admin only.".
 */
export function Admin() {
  const [data, setData] = useState<{ rows: AuditRow[]; counts: Count[] } | null>(null);
  const [error, setError] = useState("");
  const [email, setEmail] = useState(""); // "" = everyone
  useEffect(() => {
    let live = true;
    const load = () =>
      fetch(`/api/admin/audit${email ? `?email=${encodeURIComponent(email)}` : ""}`)
        .then(async (r) => {
          if (!r.ok) throw new Error(r.status === 403 ? "Admin only." : `Request failed (${r.status})`);
          return r.json();
        })
        .then((d) => {
          if (live) {
            setData(d);
            setError("");
          }
        })
        .catch((e) => {
          if (live) setError(e instanceof Error ? e.message : "Could not load the audit log");
        });
    load();
    const id = setInterval(load, 30_000);
    return () => {
      live = false;
      clearInterval(id);
    };
  }, [email]);
  // The picker lists the people of the last 7 days (the counts are never filtered), plus the chosen one if they are older.
  const emails = data ? [...new Set([...data.counts.map((c) => c.email), ...(email ? [email] : [])])] : [];

  return (
    <main className="page">
      <h1>Audit log</h1>
      {error && (
        <p role="alert" className="callout callout-error">
          {error}
        </p>
      )}
      {!data && !error && (
        <p className="state" role="status">
          Loading...
        </p>
      )}
      {data && (
        <>
          <p className="page-lede">
            Refreshes every 30 seconds. Last {data.rows.length} questions{email ? ` from ${email}` : ""}.
          </p>
          <section className="section">
            <h2>Questions per person</h2>
            <div className="card table-card">
              <table className="data-table">
                <thead>
                  <tr>
                    <th scope="col">Email</th>
                    <th scope="col" className="num">
                      Questions
                    </th>
                    <th scope="col">Last</th>
                  </tr>
                </thead>
                <tbody>
                  {data.counts.map((c) => (
                    <tr key={c.email}>
                      <td>{c.email}</td>
                      <td className="num">{c.n}</td>
                      <td className="mono nowrap">{c.last}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
          <section className="section">
            <h2>Latest questions</h2>
            <p>
              <label>
                Email{" "}
                <select value={email} onChange={(e) => setEmail(e.target.value)}>
                  <option value="">Everyone</option>
                  {emails.map((e) => (
                    <option key={e} value={e}>
                      {e}
                    </option>
                  ))}
                </select>
              </label>
            </p>
            <div className="card table-card">
              <table dir="ltr" className="data-table">
                <thead>
                  <tr>
                    {HEADS.map(([h, numeric]) => (
                      <th key={h} scope="col" className={numeric ? "num" : undefined}>
                        {h}
                      </th>
                    ))}
                  </tr>
                </thead>
                <tbody>
                  {data.rows.map((r) => {
                    const guard = parsed<Guard>(r.guard);
                    const attempts = parsed<Attempt[]>(r.attempts) ?? [];
                    return (
                      <tr key={r.id}>
                        <td className="mono nowrap">{r.ts}</td>
                        <td>{r.email}</td>
                        <td className="q" dir="auto">
                          {r.question}
                          {r.history_len ? <span className="badge"> +{r.history_len} earlier turns</span> : null}
                          {r.answer !== null && (
                            <details>
                              <summary>Answer ({r.answer.length.toLocaleString("en-US")} characters)</summary>
                              <div style={{ whiteSpace: "pre-wrap", overflowWrap: "anywhere" }}>{r.answer}</div>
                            </details>
                          )}
                        </td>
                        <td>
                          <span className="badge">{r.lang}</span>
                        </td>
                        <td className="mono">{r.answered_by ?? r.model}</td>
                        <td>
                          {guard && (
                            <span
                              className={`badge ${guard.result === "passed" ? "badge-ok" : guard.result === "blocked" ? "badge-bad" : "badge-warn"}`}
                            >
                              {guard.result}
                            </span>
                          )}
                          {guard?.flagged.length ? <div className="mono">flagged: {guard.flagged.join(", ")}</div> : null}
                        </td>
                        <td className="mono">
                          {attempts.map((a, i) => (
                            <div key={i}>
                              {a.model} {a.outcome} {a.ms.toLocaleString("en-US")} ms {a.tokens.toLocaleString("en-US")} tok
                            </div>
                          ))}
                        </td>
                        <td className="num">{r.latency_ms.toLocaleString("en-US")}</td>
                        <td>
                          <span
                            className={`badge ${r.outcome === "stop" ? "badge-ok" : r.outcome === "error" ? "badge-bad" : "badge-warn"}`}
                          >
                            {r.outcome}
                          </span>
                        </td>
                        <td className="num">{r.steps}</td>
                        <td className="mono">{r.tools}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </main>
  );
}
