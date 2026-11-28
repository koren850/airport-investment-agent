import type { Row } from "./types";

const HUBS: Record<string, string> = { L: "Large hubs", M: "Medium hubs", S: "Small hubs", N: "Non-hubs" };
const num = (n?: number) => (n === undefined ? "n/a" : n.toLocaleString("en-US"));
const cell = { padding: "2px 8px", textAlign: "left" } as const;

// Everything here comes from the score_airports tool result, never from the model's text.
export function Dashboard({ rows }: { rows: Row[] }) {
  const strong = rows.filter((r) => r.verdict === "Strong candidate");
  const tiles: [string, string][] = [
    ["Airports ranked", num(rows.length)],
    ["Strong candidates", num(strong.length)],
    ["Boardings at stake (2035)", num(strong.reduce((n, r) => n + (r.addedBoardingsTo2035 ?? 0), 0))],
  ];
  return (
    <div dir="ltr" style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "8px 0" }}>
      {tiles.map(([label, value]) => (
        <div key={label} style={{ border: "1px solid #ccc", borderRadius: 6, padding: "6px 12px", minWidth: 140 }}>
          <div style={{ fontSize: 12, color: "#555" }}>{label}</div>
          <div style={{ fontSize: 24, fontWeight: 600 }}>{value}</div>
        </div>
      ))}
    </div>
  );
}

export function Ranking({ rows }: { rows: Row[] }) {
  return (
    <div dir="ltr" style={{ overflowX: "auto" }}>
      <Dashboard rows={rows} />
      {Object.entries(HUBS).map(([hub, title]) => {
        const group = rows.filter((r) => r.hub === hub);
        if (!group.length) return null;
        return (
          <table key={hub} style={{ borderCollapse: "collapse", width: "100%", marginBottom: 12, fontSize: 14 }}>
            <caption style={{ textAlign: "left", fontWeight: 600 }}>{title}</caption>
            <thead>
              <tr>{["#", "Airport", "Score", "Range", "Confidence", "Verdict", "Added boardings", "Flags"].map((h) => <th key={h} style={cell}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {group.map((r) => (
                <tr key={r.iata} style={{ borderTop: "1px solid #ddd" }}>
                  <td style={cell}>{rows.indexOf(r) + 1}</td>
                  <td style={cell}>{r.iata} <small>{r.name}</small></td>
                  <td style={{ ...cell, minWidth: 90 }}>
                    {r.score ?? "n/a"}
                    <div style={{ background: "#e5e5e5", height: 6 }}><div style={{ background: "#2a6fdb", height: 6, width: (r.score ?? 0) + "%" }} /></div>
                  </td>
                  <td style={cell}>{r.range ?? "n/a"}</td>
                  <td style={cell}>{Math.round(r.confidence * 100)}%</td>
                  <td style={cell}>{r.verdict}</td>
                  <td style={cell}>{num(r.addedBoardingsTo2035)}</td>
                  <td style={cell}>{r.flags.join(", ")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        );
      })}
    </div>
  );
}
