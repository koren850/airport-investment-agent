// The ranking table of an answer, drawn from the score_airports tool result: one table per hub class, with summary tiles, weight
// sliders that re-rank in the browser, and a score breakdown that opens under a row. App.tsx puts it inside the answer card.
import { Fragment, type ReactNode, useEffect, useId, useMemo, useRef, useState } from "react";
import { WEIGHTS, type Weights } from "../../src/core/scoring/config";
import type { AirportMetrics } from "../../src/core/scoring/score";
import { Breakdown } from "./Breakdown";
import { CountUp } from "./CountUp";
import { SlidersIcon } from "./icons";
import { dirFor, flagText, type Labels, type Lang, labelsFor } from "./labels";
import { opened, setReranked } from "./links";
import { groupOf } from "./mapGroups";
import { HUB_ORDER, nationalData, nationalNow, placeInTable } from "./national";
import { hasSummary, rerank } from "./rerank";
import type { RankedRow, ScoreFull } from "./types";
import { COLUMN_HIDES, columnCount, type Hides, type Tier, tierOf } from "./tiers";
import { WeightSliders } from "./WeightSliders";

/** A number with thousands separators, or `na` when there is none. */
const num = (n: number | undefined, na: string) => (n === undefined ? na : n.toLocaleString("en-US"));
// [heading, the tier it gives way at, a number column]: Verdict stays next to Score; Range, Confidence and Flags give way when narrow
// (the flags move under the airport name), Added boardings too on a phone. COLUMN_HIDES (tiers.ts) holds the same order.
const columns = (t: Labels): [string, Hides, boolean][] => [
  ["#", COLUMN_HIDES[0], true],
  [t.colAirport, COLUMN_HIDES[1], false],
  [t.colScore, COLUMN_HIDES[2], false],
  [t.colVerdict, COLUMN_HIDES[3], false],
  [t.colRange, COLUMN_HIDES[4], true],
  [t.colConfidence, COLUMN_HIDES[5], true],
  [t.colAdded, COLUMN_HIDES[6], true],
  [t.colFlags, COLUMN_HIDES[7], false],
];
/** The flags of a row as chips: the plain label is shown, the reason and the flag id are in the tooltip. */
const flagChips = (flags: string[], t: Labels) =>
  flags.map((f) => {
    const { label, why } = flagText(t, f);
    return (
      <span key={f} className="flag" title={`${why} (${f})`}>
        {label}
      </span>
    );
  });
/** Class names joined, the false ones left out; undefined when none is left, so no empty class attribute is written. */
const cls = (...names: (string | false | undefined)[]) => names.filter(Boolean).join(" ") || undefined;
/** How wide `el` is, as a tier (wide, narrow or tight), kept up to date as it resizes. The table follows its own box, not the window: the panel beside the map is narrow on a wide screen. */
function useTier(el: React.RefObject<HTMLElement | null>): Tier {
  const [tier, setTier] = useState<Tier>("tight");
  useEffect(() => {
    const box = el.current;
    if (!box) return;
    const check = () => setTier(tierOf(box.clientWidth));
    check();
    if (typeof ResizeObserver === "undefined") return;
    const ro = new ResizeObserver(check);
    ro.observe(box);
    return () => ro.disconnect();
  }, [el]);
  return tier;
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
/** The three tiles above a ranking: the rows of the answer, the strong candidates among them, and the boardings those add by 2035. */
function Dashboard({ rows, t }: { rows: RankedRow[]; t: Labels }) {
  const strong = rows.filter((r) => r.verdict === "Strong candidate");
  const tiles: [string, number, string][] = [
    [t.tileRanked, rows.length, ""],
    [t.tileStrong, strong.length, ""],
    [t.tileAdded, strong.reduce((n, r) => n + (r.addedBoardingsTo2035 ?? 0), 0), "+"],
  ];
  return (
    <dl className="kpis">
      {tiles.map(([label, value, sign]) => (
        <div key={label} className="kpi">
          <dt>{label}</dt>
          <dd>
            <CountUp value={value} prefix={value > 0 ? sign : ""} />
          </dd>
        </div>
      ))}
    </dl>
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

/**
 * The ranking of one answer, grouped by hub class, large hubs first. `rows` are the server's. When every row carries its metrics,
 * the reader can move the weights and the table is scored again here, with no request; a click on an airport code, or on its dot
 * on the map, then opens its breakdown. With fewer than three scored rows the tiles and the sliders are left out.
 */
export function Ranking({
  rows: serverRows,
  full,
  lang = "en",
  answer,
}: {
  rows: RankedRow[];
  full?: ScoreFull;
  lang?: Lang;
  /** The place of the answer in the conversation: how the map pane names this table (links.ts). */
  answer: number;
}) {
  const t = labelsFor(lang);
  const COLUMNS = useMemo(() => columns(t), [t]);
  const serverWeights = full?.weights ?? WEIGHTS;
  const sortBy = full?.sortBy ?? "score";
  const [weights, setWeights] = useState<Weights>(serverWeights);
  const [selected, setSelected] = useState<string>();
  const uid = useId();
  const root = useRef<HTMLDivElement>(null);
  const tier = useTier(root);
  const [tuning, setTuning] = useState(false); // the weight sliders are open
  const shownColumns = columnCount(tier); // the breakdown row spans exactly the columns on screen; a wider span would add empty columns and squeeze the real ones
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
  // An answer sorted by something other than score (growth since 2019, boardings) keeps that order when the weights move: only the
  // scores, # and verdicts change. The reader can switch the table to score order; the sort is stable, so ties keep the asked order.
  const [byScore, setByScore] = useState(false);
  const sortName = t.sortNames[sortBy];
  const rows = useMemo(() => {
    const scored = canRerank && changed ? rerank(serverRows, weights, sortBy, serverWeights, national) : serverRows;
    return byScore && sortBy !== "score" ? [...scored].sort((a, b) => (b.score ?? -Infinity) - (a.score ?? -Infinity)) : scored;
  }, [serverRows, weights, sortBy, serverWeights, canRerank, changed, national, byScore]);
  const nationalRank = !changed || national !== undefined;
  const inTable = useMemo(() => placeInTable(rows), [rows]);
  const summary = hasSummary(rows); // under 3 ranked rows the tiles and sliders add nothing
  // The map pane draws the verdicts this table shows: after the sliders moved it gets the re-ranked rows.
  useEffect(() => {
    setReranked(answer, canRerank && changed ? rows : undefined);
  }, [answer, canRerank, changed, rows]);
  useEffect(() => () => setReranked(answer, undefined), [answer]);
  // A click on a dot of the map opens that airport's row here.
  useEffect(
    () =>
      opened.subscribe(() => {
        const now = opened.get();
        if (canRerank && now?.answer === answer && serverRows.some((r) => r.iata === now.iata)) setSelected(now.iata);
      }),
    [answer, canRerank, serverRows],
  );
  const tunable = canRerank && summary;
  return (
    <div
      ref={root}
      dir={dirFor(lang)}
      className={tier === "wide" ? "ranking" : tier === "narrow" ? "ranking is-narrow" : "ranking is-narrow is-tight"}
    >
      {summary && <Dashboard rows={rows} t={t} />}
      {tunable && (
        <div className="tune">
          <button
            type="button"
            className={tuning ? "btn btn-sm tune-btn is-open" : "btn btn-sm tune-btn"}
            aria-expanded={tuning}
            aria-controls={`${uid}-weights`}
            onClick={() => setTuning(!tuning)}
          >
            <SlidersIcon />
            {t.adjustWeights}
            {changed && <span className="tune-flag">{t.weightsChanged}</span>}
          </button>
          <div id={`${uid}-weights`} className="drawer" data-open={tuning} inert={!tuning}>
            <div className="drawer-inner">
              <WeightSliders
                weights={weights}
                serverWeights={serverWeights}
                changed={changed}
                scope={{ filter: full?.filter, minHub: full?.minHub, sortBy }}
                onChange={setWeights}
                onReset={() => setWeights(serverWeights)}
                t={t}
              />
            </div>
          </div>
        </div>
      )}
      {sortBy !== "score" && sortName && tunable && (
        <p className="sort-note">
          <span>{byScore ? t.sortedByScore : t.sortNote(sortName)}</span>
          <button type="button" className="btn btn-sm" aria-pressed={byScore} onClick={() => setByScore(!byScore)}>
            {t.sortByScore}
          </button>
        </p>
      )}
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
                <col className="opt-xs added-col" />
                <col className="opt flags-col" />
              </colgroup>
              <caption>
                {t.hubs[hub]}{" "}
                <small className="caption-note">{t.classNote(group.length, nationalRank, group.find((r) => r.classSize)?.classSize)}</small>
              </caption>
              <thead>
                <tr>
                  {COLUMNS.map(([h, hides, numeric]) => (
                    <th
                      key={h}
                      scope="col"
                      className={cls(hides === "narrow" && "opt", hides === "tight" && "opt-xs", numeric && "num")}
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
                    <tr id={`${uid}-${r.iata}`} data-iata={r.iata} className={cls("row", r.iata === selected && "is-selected")}>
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
                        {r.flags.length > 0 && <span className="flags-inline">{flagChips(r.flags, t)}</span>}
                      </td>
                      <td>
                        <Score value={r.score} na={t.na} />
                      </td>
                      <td>
                        <span className={`pill pill-${groupOf(r)}`}>{t.verdict(r.rule, r.verdict)}</span>
                      </td>
                      <td className="opt num">{r.range ?? t.na}</td>
                      <td className="opt num">{Math.round(r.confidence * 100)}%</td>
                      <td className="opt-xs num">{num(r.addedBoardingsTo2035, t.na)}</td>
                      <td className="opt">{flagChips(r.flags, t)}</td>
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
