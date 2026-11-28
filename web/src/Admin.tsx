import { useEffect, useState, type CSSProperties } from "react";

// #/admin: the audit log of reviewer questions. Plain tables, refreshed every 30 s. The server refuses anyone but the admin.
interface AuditRow { id: number; ts: string; email: string; question: string; lang: string; model: string; latency_ms: number; outcome: string; steps: number; tools: string }
interface Count { email: string; n: number; last: string }
const cell: CSSProperties = { border: "1px solid #ddd", padding: "4px 8px", textAlign: "left", verticalAlign: "top" };
const table: CSSProperties = { borderCollapse: "collapse", fontSize: 13, marginBottom: 16 };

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
        .then((d) => { if (live) { setData(d); setError(""); } })
        .catch((e) => { if (live) setError(e instanceof Error ? e.message : "Could not load the audit log"); });
    load();
    const id = setInterval(load, 30_000);
    return () => { live = false; clearInterval(id); };
  }, []);

  return (
    <main style={{ maxWidth: 1100, margin: "0 auto", padding: 16, fontFamily: "system-ui, sans-serif" }}>
      <h1>Audit log</h1>
      {error && <p role="alert" style={{ color: "crimson" }}>{error}</p>}
      {!data && !error && <p>Loading...</p>}
      {data && (
        <>
          <p style={{ fontSize: 13 }}>Refreshes every 30 seconds. Last {data.rows.length} questions.</p>
          <h2>Questions per person</h2>
          <table style={table}>
            <thead><tr><th style={cell}>Email</th><th style={cell}>Questions</th><th style={cell}>Last</th></tr></thead>
            <tbody>{data.counts.map((c) => <tr key={c.email}><td style={cell}>{c.email}</td><td style={cell}>{c.n}</td><td style={cell}>{c.last}</td></tr>)}</tbody>
          </table>
          <h2>Latest questions</h2>
          <div style={{ overflowX: "auto" }}>
            <table dir="ltr" style={table}>
              <thead><tr>{["Time", "Email", "Question", "Lang", "Model", "ms", "Outcome", "Steps", "Tools"].map((h) => <th key={h} style={cell}>{h}</th>)}</tr></thead>
              <tbody>
                {data.rows.map((r) => (
                  <tr key={r.id}>
                    <td style={cell}>{r.ts}</td><td style={cell}>{r.email}</td><td style={{ ...cell, maxWidth: 420 }} dir="auto">{r.question}</td>
                    <td style={cell}>{r.lang}</td><td style={cell}>{r.model}</td><td style={cell}>{r.latency_ms}</td><td style={cell}>{r.outcome}</td><td style={cell}>{r.steps}</td><td style={cell}>{r.tools}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </main>
  );
}
