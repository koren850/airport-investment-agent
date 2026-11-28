import { Fragment, type ReactNode, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { WEIGHTS, type Weights } from "../../src/core/scoring/config";
import type { AirportMetrics } from "../../src/core/scoring/score";
import { AirportMap } from "./AirportMap";
import { Breakdown } from "./Breakdown";
import { dirFor, flagText, type Labels, type Lang, labelsFor } from "./labels";
import { groupOf } from "./mapGroups";
import { HUB_ORDER, nationalData, nationalNow, placeInTable } from "./national";
import { hasSummary, rerank } from "./rerank";
import type { RankedRow, ScoreFull } from "./types";
import { WeightSliders } from "./WeightSliders";

const num = (n: number | undefined, na: string) => (n === undefined ? na : n.toLocaleString("en-US"));
// [heading, hidden on narrow screens, a number column]: Verdict stays next to Score; Range and Confidence give way.
const columns = (t: Labels): [string, boolean, boolean][] => [
  ["#", false, true],
  [t.colAirport, false, false],
  [t.colScore, false, false],
  [t.colVerdict, false, false],
  [t.colRange, true, true],
  [t.colConfidence, true, true],
  [t.colAdded, false, true],
  [t.colFlags, false, false],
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
function ScrollBox({ children, hint }: { children: ReactNode; hint: string }) {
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
          {hint}
        </p>
      )}
    </div>
  );
}

// Everything here comes from the score_airports tool result, never from the model's text.
function Dashboard({ rows, t }: { rows: RankedRow[]; t: Labels }) {
  const strong = rows.filter((r) => r.verdict === "Strong candidate");
  const tiles: [string, string][] = [
    [t.tileRanked, num(rows.length, t.na)],
    [t.tileStrong, num(strong.length, t.na)],
    [
      t.tileAdded,
      num(
        strong.reduce((n, r) => n + (r.addedBoardingsTo2035 ?? 0), 0),
        t.na,
      ),
    ],
  ];
  return (
    <div className="tiles">
      {tiles.map(([label, value]) => (
        <div key={label} className="tile">
          <div className="tile-label">{label}</div>
          <div className="tile-value">{value}</div>
        </div>
      ))}
    </div>
  );
}

/** The number and the bar of a score. */
export const Score = ({ value, na }: { value: number | null; na: string }) => (
  <div className="score">
    <span className="score-val">{value ?? na}</span>
    <div className="bar" aria-hidden="true">
      <div className="bar-fill" style={{ width: (value ?? 0) + "%" }} />
    </div>
  </div>
);

export function Ranking({ rows: serverRows, full, lang = "en" }: { rows: RankedRow[]; full?: ScoreFull; lang?: Lang }) {
  const t = labelsFor(lang);
  const COLUMNS = useMemo(() => columns(t), [t]);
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
  // The place inside the hub class is national. At the server's weights it comes with the rows; at other weights it is computed
  // from the metrics of every hub airport (the overview file: the landing page has loaded it, so it is here on the first slider move).
  // Without that file the table counts inside itself, and its caption no longer says "nationally".
  const [national, setNational] = useState<AirportMetrics[] | undefined>(() => nationalNow()?.airports.map((a) => a.metrics));
  useEffect(() => {
    if (!changed || national) return;
    let live = true;
    nationalData()
      .then((d) => live && setNational(d.airports.map((a) => a.metrics)))
      .catch(() => {});
    return () => {
      live = false;
    };
  }, [changed, national]);
  const rows = useMemo(
    () => (canRerank && changed ? rerank(serverRows, weights, sortBy, serverWeights, national) : serverRows),
    [serverRows, weights, sortBy, serverWeights, canRerank, changed, national],
  );
  const nationalRank = !changed || national !== undefined;
  const inTable = useMemo(() => placeInTable(rows), [rows]);
  const summary = hasSummary(rows); // under 3 ranked rows the tiles and sliders add nothing
  return (
    <div dir={dirFor(lang)} className="ranking">
      {canRerank && summary && (
        <WeightSliders
          weights={weights}
          serverWeights={serverWeights}
          changed={changed}
          scope={{ filter: full?.filter, minHub: full?.minHub, sortBy }}
          onChange={setWeights}
          onReset={() => setWeights(serverWeights)}
          t={t}
        />
      )}
      {summary && <Dashboard rows={rows} t={t} />}
      <AirportMap
        rows={rows}
        selected={selected}
        onSelect={canRerank ? (iata) => setSelected(iata === selected ? undefined : iata) : undefined}
        t={t}
      />
      {HUB_ORDER.map((hub) => {
        const group = rows.filter((r) => r.hub === hub);
        if (!group.length) return null;
        return (
          <ScrollBox key={hub} hint={t.scrollHint}>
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
              <caption>
                {t.hubs[hub]}{" "}
                <small className="caption-note">{t.classNote(group.length, nationalRank, group.find((r) => r.classSize)?.classSize)}</small>
              </caption>
              <thead>
                <tr>
                  {COLUMNS.map(([h, opt, numeric]) => (
                    <th
                      key={h}
                      scope="col"
                      className={cls(opt && "opt", numeric && "num")}
                      {...(h === "#" ? { title: t.rankTitle(nationalRank), "aria-label": t.rankTitle(nationalRank) } : {})}
                    >
                      {h}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {group.map((r) => (
                  <Fragment key={r.iata}>
                    <tr id={`${uid}-${r.iata}`} className={cls("row", r.iata === selected && "is-selected")}>
                      <td className="num rank" title={r.classRank && r.classSize ? t.rankOf(r.classRank, r.classSize) : undefined}>
                        {nationalRank ? r.classRank : inTable.get(r.iata)}
                      </td>
                      <td>
                        {canRerank ? (
                          <button
                            type="button"
                            className="link-btn"
                            onClick={() => setSelected(r.iata === selected ? undefined : r.iata)}
                            aria-expanded={r.iata === selected}
                            title={t.showBreakdown}
                          >
                            {r.iata}
                          </button>
                        ) : (
                          <strong>{r.iata}</strong>
                        )}{" "}
                        <small className="name">{r.name}</small>
                      </td>
                      <td>
                        <Score value={r.score} na={t.na} />
                      </td>
                      <td>
                        <span className={`pill pill-${groupOf(r)}`}>{t.verdict(r.rule, r.verdict)}</span>
                      </td>
                      <td className="opt num">{r.range ?? t.na}</td>
                      <td className="opt num">{Math.round(r.confidence * 100)}%</td>
                      <td className="num">{num(r.addedBoardingsTo2035, t.na)}</td>
                      <td>
                        {r.flags.map((f) => {
                          const { label, why } = flagText(t, f);
                          return (
                            <span key={f} className="flag" title={`${why} (${f})`}>
                              {label}
                            </span>
                          );
                        })}
                      </td>
                    </tr>
                    {r.iata === selected && (
                      <tr>
                        <td colSpan={shownColumns} className="breakdown-cell">
                          <Breakdown row={r} weights={weights} fallback={serverWeights} onClose={() => setSelected(undefined)} t={t} />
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
