import { useEffect, useState } from "react";

// #/admin: the audit log of reviewer questions. Plain tables, refreshed every 30 s. The server refuses anyone but the admin.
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
}
interface Count {
  email: string;
  n: number;
  last: string;
}
// [heading, a number column]
const HEADS: [string, boolean][] = [
  ["Time", false],
  ["Email", false],
  ["Question", false],
  ["Lang", false],
  ["Model", false],
  ["ms", true],
  ["Outcome", false],
  ["Steps", true],
  ["Tools", false],
];

export function Admin() {
  const [data, setData] = useState<{ rows: AuditRow[]; counts: Count[] } | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    const load = () =>
      fetch("/api/admin/audit")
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
  }, []);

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
          <p className="page-lede">Refreshes every 30 seconds. Last {data.rows.length} questions.</p>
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
                  {data.rows.map((r) => (
                    <tr key={r.id}>
                      <td className="mono nowrap">{r.ts}</td>
                      <td>{r.email}</td>
                      <td className="q" dir="auto">
                        {r.question}
                      </td>
                      <td>
                        <span className="badge">{r.lang}</span>
                      </td>
                      <td className="mono">{r.model}</td>
                      <td className="num">{r.latency_ms.toLocaleString("en-US")}</td>
                      <td>
                        <span className={`badge ${r.outcome === "stop" ? "badge-ok" : r.outcome === "error" ? "badge-bad" : "badge-warn"}`}>
                          {r.outcome}
                        </span>
                      </td>
                      <td className="num">{r.steps}</td>
                      <td className="mono">{r.tools}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </section>
        </>
      )}
    </main>
  );
}
