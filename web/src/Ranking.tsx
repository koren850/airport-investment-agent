import { Fragment, type ReactNode, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { WEIGHTS, type Weights } from "../../src/core/scoring/config";
import { Breakdown } from "./Breakdown";
import { groupOf } from "./mapGroups";
import { hasSummary, rerank } from "./rerank";
import type { RankedRow, ScoreFull } from "./types";
import { UsMap } from "./UsMap";
import { WeightSliders } from "./WeightSliders";

const HUBS: Record<string, string> = { L: "Large hubs", M: "Medium hubs", S: "Small hubs", N: "Non-hubs" };
const num = (n?: number) => (n === undefined ? "n/a" : n.toLocaleString("en-US"));
// [heading, hidden on narrow screens]: Verdict stays next to Score; Range and Confidence give way.
// [heading, hidden on narrow screens, a number column]
const COLUMNS: [string, boolean, boolean][] = [
  ["#", false, true],
  ["Airport", false, false],
  ["Score", false, false],
  ["Verdict", false, false],
  ["Range", true, true],
  ["Confidence", true, true],
  ["Added boardings", false, true],
  ["Flags", false, false],
];
const cls = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(" ") || undefined;
/** True on a narrow screen, where the stylesheet hides the Range and Confidence columns. Must match the max-width in styles.css. */
const NARROW = "(max-width: 640px)";
function useNarrow(): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const m = window.matchMedia(NARROW);
      m.addEventListener("change", onChange);
      return () => m.removeEventListener("change", onChange);
    },
    () => window.matchMedia(NARROW).matches,
  );
}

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
    <div className="hub-block">
      <div ref={box} className="hub-scroll">
        {children}
      </div>
      {overflows && (
        <p className="scroll-hint" aria-hidden="true">
          Scroll sideways for added boardings and flags
        </p>
      )}
    </div>
  );
}

// Everything here comes from the score_airports tool result, never from the model's text.
function Dashboard({ rows }: { rows: RankedRow[] }) {
  const strong = rows.filter((r) => r.verdict === "Strong candidate");
  const tiles: [string, string][] = [
    ["Airports ranked", num(rows.length)],
    ["Strong candidates", num(strong.length)],
    ["Added boardings by 2035, strong candidates", num(strong.reduce((n, r) => n + (r.addedBoardingsTo2035 ?? 0), 0))],
  ];
  return (
    <div dir="ltr" className="tiles">
      {tiles.map(([label, value]) => (
        <div key={label} className="tile">
          <div className="tile-label">{label}</div>
          <div className="tile-value">{value}</div>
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
  const narrow = useNarrow();
  const shownColumns = COLUMNS.filter(([, opt]) => !opt || !narrow).length; // the breakdown row spans exactly the columns on screen; a wider span would add empty columns and squeeze the real ones
  // a click on the map may select a row far down the page: bring it into view
  useEffect(() => {
    if (selected) document.getElementById(`${uid}-${selected}`)?.scrollIntoView({ block: "nearest" });
  }, [selected, uid]);
  const canRerank = serverRows.every((r) => r.metrics);
  const changed = (Object.keys(weights) as (keyof Weights)[]).some((k) => weights[k] !== serverWeights[k]);
  const rows = useMemo(
    () => (canRerank && changed ? rerank(serverRows, weights, sortBy, serverWeights) : serverRows),
    [serverRows, weights, sortBy, serverWeights, canRerank, changed],
  );
  const summary = hasSummary(rows); // under 3 ranked rows the tiles and sliders add nothing
  const rank = useMemo(() => new Map(rows.map((r, i) => [r.iata, i + 1])), [rows]);
  return (
    <div dir="ltr" className="ranking">
      {canRerank && summary && (
        <WeightSliders
          weights={weights}
          serverWeights={serverWeights}
          changed={changed}
          scope={{ filter: full?.filter, minHub: full?.minHub, sortBy }}
          onChange={setWeights}
          onReset={() => setWeights(serverWeights)}
        />
      )}
      {summary && <Dashboard rows={rows} />}
      <UsMap
        rows={rows}
        selected={selected}
        onSelect={canRerank ? (iata) => setSelected(iata === selected ? undefined : iata) : undefined}
      />
      {Object.entries(HUBS).map(([hub, title]) => {
        const group = rows.filter((r) => r.hub === hub);
        if (!group.length) return null;
        return (
          <ScrollBox key={hub}>
            <table className="hub-table">
              <colgroup>
                <col className="rank-col" />
                <col className="airport-col" />
                <col className="score-col" />
                <col className="verdict-col" />
                <col className="opt range-col" />
                <col className="opt conf-col" />
                <col className="added-col" />
                <col />
              </colgroup>
              <caption>{title}</caption>
              <thead>
                <tr>
                  {COLUMNS.map(([h, opt, numeric]) => (
                    <th key={h} scope="col" className={cls(opt && "opt", numeric && "num")}>
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {group.map((r) => (
                  <Fragment key={r.iata}>
                    <tr id={`${uid}-${r.iata}`} className={cls("row", r.iata === selected && "is-selected")}>
                      <td className="num rank">{rank.get(r.iata)}</td>
                      <td>
                        {canRerank ? (
                          <button
                            type="button"
                            className="link-btn"
                            onClick={() => setSelected(r.iata === selected ? undefined : r.iata)}
                            aria-expanded={r.iata === selected}
                            title="Show how this score is made"
                          >
                            {r.iata}
                          </button>
                        ) : (
                          <strong>{r.iata}</strong>
                        )}{" "}
                        <small className="name">{r.name}</small>
                      </td>
                      <td>
                        <div className="score">
                          <span className="score-val">{r.score ?? "n/a"}</span>
                          <div className="bar" aria-hidden="true">
                            <div className="bar-fill" style={{ width: (r.score ?? 0) + "%" }} />
                          </div>
                        </div>
                      </td>
                      <td>
                        <span className={`pill pill-${groupOf(r)}`}>{r.verdict}</span>
                      </td>
                      <td className="opt num">{r.range ?? "n/a"}</td>
                      <td className="opt num">{Math.round(r.confidence * 100)}%</td>
                      <td className="num">{num(r.addedBoardingsTo2035)}</td>
                      <td>
                        {r.flags.map((f) => (
                          <span key={f} className="flag">
                            {f}
                          </span>
                        ))}
                      </td>
                    </tr>
                    {r.iata === selected && (
                      <tr>
                        <td colSpan={shownColumns} className="breakdown-cell">
                          <Breakdown row={r} weights={weights} fallback={serverWeights} onClose={() => setSelected(undefined)} />
                        </td>
                      </tr>
                    )}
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
