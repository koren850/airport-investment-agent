import { Fragment, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { WEIGHTS, type Weights } from "../../src/core/scoring/config";
import { Breakdown } from "./Breakdown";
import { hasSummary, rerank } from "./rerank";
import type { RankedRow, ScoreFull } from "./types";
import { UsMap } from "./UsMap";
import { WeightSliders } from "./WeightSliders";

const HUBS: Record<string, string> = { L: "Large hubs", M: "Medium hubs", S: "Small hubs", N: "Non-hubs" };
const num = (n?: number) => (n === undefined ? "n/a" : n.toLocaleString("en-US"));
// [heading, hidden on narrow screens]: Verdict stays next to Score; Range and Confidence give way.
const COLUMNS: [string, boolean][] = [["#", false], ["Airport", false], ["Score", false], ["Verdict", false], ["Range", true], ["Confidence", true], ["Added boardings", false], ["Flags", false]];
/** The sideways-scrolling box of a table. The hint under it shows only while the table really is wider than the box. */
function ScrollBox({ children }: { children: ReactNode }) {
  const box = useRef<HTMLDivElement>(null);
  const [overflows, setOverflows] = useState(false);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const check = () => setOverflows(el.scrollWidth > el.clientWidth + 1);
    check();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(check);
    ro.observe(el);
    if (el.firstElementChild) ro.observe(el.firstElementChild);
    return () => ro.disconnect();
  }, []);
  return (
    <div style={{ marginBottom: 12 }}>
      <div ref={box} className="hub-scroll">{children}</div>
      {overflows && <p className="scroll-hint" aria-hidden="true">Scroll sideways for added boardings and flags</p>}
    </div>
  );
}

const cell = { padding: "2px 8px", textAlign: "left" } as const;

// Everything here comes from the score_airports tool result, never from the model's text.
function Dashboard({ rows }: { rows: RankedRow[] }) {
  const strong = rows.filter((r) => r.verdict === "Strong candidate");
  const tiles: [string, string][] = [
    ["Airports ranked", num(rows.length)],
    ["Strong candidates", num(strong.length)],
    ["Added boardings by 2035, strong candidates", num(strong.reduce((n, r) => n + (r.addedBoardingsTo2035 ?? 0), 0))],
  ];
  return (
    <div dir="ltr" style={{ display: "flex", gap: 8, flexWrap: "wrap", margin: "8px 0" }}>
      {tiles.map(([label, value]) => (
        <div key={label} style={{ border: "1px solid #ccc", borderRadius: 6, padding: "6px 12px", minWidth: 140, maxWidth: 220 }}>
          <div style={{ fontSize: 12, color: "#555" }}>{label}</div>
          <div style={{ fontSize: 24, fontWeight: 600 }}>{value}</div>
        </div>
      ))}
    </div>
  );
}

export function Ranking({ rows: serverRows, full }: { rows: RankedRow[]; full?: ScoreFull }) {
  const serverWeights = full?.weights ?? WEIGHTS;
  const sortBy = full?.sortBy ?? "score";
  const [weights, setWeights] = useState<Weights>(serverWeights);
  const [selected, setSelected] = useState<string>();
  const uid = useId();
  // a click on the map may select a row far down the page: bring it into view
  useEffect(() => { if (selected) document.getElementById(`${uid}-${selected}`)?.scrollIntoView({ block: "nearest" }); }, [selected, uid]);
  const canRerank = serverRows.every((r) => r.metrics);
  const changed = (Object.keys(weights) as (keyof Weights)[]).some((k) => weights[k] !== serverWeights[k]);
  const rows = useMemo(() => (canRerank && changed ? rerank(serverRows, weights, sortBy, serverWeights) : serverRows), [serverRows, weights, sortBy, serverWeights, canRerank, changed]);
  const summary = hasSummary(rows); // under 3 ranked rows the tiles and sliders add nothing
  const rank = useMemo(() => new Map(rows.map((r, i) => [r.iata, i + 1])), [rows]);
  return (
    <div dir="ltr">
      {canRerank && summary && <WeightSliders weights={weights} serverWeights={serverWeights} changed={changed} scope={{ filter: full?.filter, minHub: full?.minHub, sortBy }} onChange={setWeights} onReset={() => setWeights(serverWeights)} />}
      {summary && <Dashboard rows={rows} />}
      <UsMap rows={rows} selected={selected} onSelect={canRerank ? (iata) => setSelected(iata === selected ? undefined : iata) : undefined} />
      {Object.entries(HUBS).map(([hub, title]) => {
        const group = rows.filter((r) => r.hub === hub);
        if (!group.length) return null;
        return (
          <ScrollBox key={hub}>
          <table className="hub-table">
            <colgroup>
              <col style={{ width: 36 }} /><col /><col className="score-col" style={{ width: 90 }} /><col style={{ width: 130 }} />
              <col className="opt" style={{ width: 80 }} /><col className="opt" style={{ width: 104 }} /><col style={{ width: 100 }} /><col />
            </colgroup>
            <caption style={{ textAlign: "left", fontWeight: 600 }}>{title}</caption>
            <thead>
              <tr>{COLUMNS.map(([h, opt]) => <th key={h} className={opt ? "opt" : undefined} style={cell}>{h}</th>)}</tr>
            </thead>
            <tbody>
              {group.map((r) => (
                <Fragment key={r.iata}>
                  <tr id={`${uid}-${r.iata}`} style={{ borderTop: "1px solid #ddd", background: r.iata === selected ? "#eef4ff" : undefined }}>
                    <td style={cell}>{rank.get(r.iata)}</td>
                    <td style={cell}>
                      {canRerank ? (
                        <button onClick={() => setSelected(r.iata === selected ? undefined : r.iata)} aria-expanded={r.iata === selected} title="Show how this score is made"
                          style={{ background: "none", border: 0, padding: 0, font: "inherit", cursor: "pointer", color: "#2a6fdb", textDecoration: "underline" }}>{r.iata}</button>
                      ) : r.iata}{" "}<small>{r.name}</small>
                    </td>
                    <td style={{ ...cell, minWidth: 90 }}>
                      {r.score ?? "n/a"}
                      <div style={{ background: "#e5e5e5", height: 6 }}><div style={{ background: "#2a6fdb", height: 6, width: (r.score ?? 0) + "%" }} /></div>
                    </td>
                    <td style={cell}>{r.verdict}</td>
                    <td className="opt" style={cell}>{r.range ?? "n/a"}</td>
                    <td className="opt" style={cell}>{Math.round(r.confidence * 100)}%</td>
                    <td style={cell}>{num(r.addedBoardingsTo2035)}</td>
                    <td style={cell}>{r.flags.join(", ")}</td>
                  </tr>
                  {r.iata === selected && <tr><td colSpan={8} style={cell}><Breakdown row={r} weights={weights} fallback={serverWeights} onClose={() => setSelected(undefined)} /></td></tr>}
                </Fragment>
              ))}
            </tbody>
          </table>
          </ScrollBox>
        );
      })}
    </div>
  );
}
