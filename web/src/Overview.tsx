// The national overview on the landing page (the Welcome section of App.tsx): three figures and the top candidates of each hub class.
import { type KeyboardEvent, useMemo, useRef, useState } from "react";
import { CountUp } from "./CountUp";
import { labelsFor } from "./labels";
import { groupOf } from "./mapGroups";
import { topPerClass } from "./national";
import type { RankedRow } from "./types";

const TOP = 5; // candidates listed per hub class
const t = labelsFor("en"); // the landing page is in English: no question has set a language yet
/** The short names on the hub class tabs; the full name of the class is the tab's accessible name. */
const SHORT: Record<string, string> = { L: "Large", M: "Medium", S: "Small", N: "Non-hub" };

/**
 * The landing overview, shown before the first question: the national figures and the top candidates of each hub class, one class at a time.
 * The airports themselves are on the map pane next to it. Scored in the browser from a static file, with the same code the agent's tool
 * runs: no model call, no Worker request. A row hovered here is marked on the map (links.ts, by its data-iata); a click hands it to `onPick`.
 */
export function Overview({ rows, error, onPick }: { rows: RankedRow[] | undefined; error: string; onPick: (row: RankedRow) => void }) {
  const tops = useMemo(() => topPerClass(rows ?? [], TOP), [rows]);
  const [hub, setHub] = useState("L");
  const tabs = useRef<HTMLDivElement>(null);
  if (error)
    return (
      <p className="overview-missing callout" role="status">
        {error}
      </p>
    );
  if (!rows) return <div className="overview overview-loading skeleton-block" role="status" aria-label="Loading the national overview" />;
  const strong = rows.filter((r) => groupOf(r) === "strong");
  const at = Math.max(
    0,
    tops.findIndex((c) => c.hub === hub),
  );
  const shown = tops[at];
  const onKey = (e: KeyboardEvent) => {
    const step = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!step) return;
    e.preventDefault();
    const next = tops[(at + step + tops.length) % tops.length]!;
    setHub(next.hub);
    tabs.current?.querySelector<HTMLElement>(`[data-hub="${next.hub}"]`)?.focus();
  };
  const stats: [number, string, string][] = [
    [rows.filter((r) => r.score !== null).length, "", "airports scored"],
    [strong.length, "", "strong candidates"],
    [strong.reduce((n, r) => n + (r.addedBoardingsTo2035 ?? 0), 0), "+", "boardings there by 2035"],
  ];
  return (
    <section className="overview" aria-labelledby="overview-title">
      <dl className="stats">
        {stats.map(([value, sign, label]) => (
          <div key={label} className="stat">
            <dt>{label}</dt>
            <dd>
              <CountUp value={value} prefix={sign} />
            </dd>
          </div>
        ))}
      </dl>
      <div className="tops">
        <div className="tops-head">
          <h3 id="overview-title">Top candidates by FAA hub class</h3>
          <p className="tops-note">A score compares an airport with others of its class. Hover a row to find it on the map.</p>
        </div>
        {shown && (
          <>
            <div
              ref={tabs}
              className="seg"
              role="tablist"
              aria-label="Hub class"
              style={{ "--n": tops.length, "--i": at } as React.CSSProperties}
              onKeyDown={onKey}
            >
              {tops.map((c) => (
                <button
                  key={c.hub}
                  type="button"
                  role="tab"
                  id={`tab-${c.hub}`}
                  data-hub={c.hub}
                  aria-selected={c.hub === shown.hub}
                  aria-controls="tops-panel"
                  aria-label={t.hubs[c.hub]}
                  tabIndex={c.hub === shown.hub ? 0 : -1}
                  onClick={() => setHub(c.hub)}
                >
                  {SHORT[c.hub] ?? c.hub}
                </button>
              ))}
            </div>
            <div id="tops-panel" role="tabpanel" aria-labelledby={`tab-${shown.hub}`} className="tops-panel" key={shown.hub}>
              <ol>
                {shown.rows.map((r) => (
                  <li key={r.iata}>
                    <button
                      type="button"
                      className="top-row"
                      data-iata={r.iata}
                      onClick={() => onPick(r)}
                      title={`Show ${r.iata}${r.name ? ` (${r.name})` : ""} on the map`}
                      aria-label={`${r.iata}${r.name ? `, ${r.name}` : ""}: rank ${r.classRank} of ${shown.total} ${t.hubs[shown.hub]!.toLowerCase()}, score ${r.score}, ${t.groups[groupOf(r)]}. Show on the map.`}
                    >
                      <span className="top-rank">{r.classRank}</span>
                      <strong>{r.iata}</strong>
                      <span className="top-name">{r.name}</span>
                      <span className="top-bar" aria-hidden="true">
                        <i style={{ width: `${r.score ?? 0}%` }} />
                      </span>
                      <span className="top-score">{r.score}</span>
                      <span className={`swatch swatch-${groupOf(r)}`} aria-hidden="true" />
                    </button>
                  </li>
                ))}
              </ol>
              <p className="tops-foot">
                Top {shown.rows.length} of {shown.total} {t.hubs[shown.hub]!.toLowerCase()} with a score
              </p>
            </div>
          </>
        )}
      </div>
    </section>
  );
}
