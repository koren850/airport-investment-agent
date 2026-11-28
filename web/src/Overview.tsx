import { useEffect, useMemo, useState } from "react";
import { labelsFor } from "./labels";
import { groupOf } from "./mapGroups";
import { classRanks, loadOverview, overviewRows, topPerClass } from "./national";
import type { RankedRow } from "./types";
import { UsMap } from "./UsMap";

const TOP = 5; // candidates listed per hub class
const t = labelsFor("en"); // the landing page is in English: no question has set a language yet
const offTab = () => false;
const num = (n: number) => n.toLocaleString("en-US");

/**
 * The landing overview, shown before the first question: every hub airport on the map and the top candidates of each hub class.
 * Scored here in the browser from a static file, with the same code the agent's tool runs: no model call, no Worker request.
 * A click on an airport hands it to `onAsk`.
 */
export function Overview({ onAsk }: { onAsk: (row: RankedRow) => void }) {
  const [rows, setRows] = useState<RankedRow[]>();
  const [error, setError] = useState("");
  useEffect(() => {
    let live = true;
    loadOverview()
      .then((data) => live && setRows(overviewRows(data)))
      .catch((e: unknown) => live && setError(e instanceof Error ? e.message : "The national overview could not be loaded."));
    return () => {
      live = false;
    };
  }, []);
  const ranks = useMemo(() => classRanks(rows ?? []), [rows]);
  const tops = useMemo(() => topPerClass(rows ?? [], TOP), [rows]);
  const byIata = useMemo(() => new Map((rows ?? []).map((r) => [r.iata, r])), [rows]);

  if (error)
    return (
      <p className="overview-missing" role="status">
        {error}
      </p>
    );
  if (!rows) return <div className="overview overview-loading skeleton" role="status" aria-label="Loading the national overview" />;

  const strong = rows.filter((r) => groupOf(r) === "strong");
  return (
    <section className="overview" aria-labelledby="overview-title">
      <div className="overview-head">
        <h3 id="overview-title">The national picture, before you ask</h3>
        <p className="overview-stats">
          <span className="meta-chip">
            <b>{num(rows.length)}</b> airports scored
          </span>
          <span className="meta-chip">
            <b>{num(strong.length)}</b> strong candidates
          </span>
          <span className="meta-chip">
            <b>+{num(strong.reduce((n, r) => n + (r.addedBoardingsTo2035 ?? 0), 0))}</b> boardings there by 2035
          </span>
          <span className="meta-chip">deterministic score, no model call</span>
        </p>
      </div>
      <div className="overview-body">
        <UsMap
          rows={rows}
          onSelect={(iata) => onAsk(byIata.get(iata)!)}
          t={t}
          action="Ask about"
          inTabOrder={offTab}
          desc="Each dot is a US hub airport, coloured by verdict and sized by added boardings to 2035. The lists next to the map name the top candidates of each hub class."
        />
        <div className="tops">
          <p className="tops-note">
            Top candidates by FAA hub class. Scores compare an airport with others of its class. Pick one to ask about it.
          </p>
          <div className="tops-grid">
            {tops.map((c) => (
              <section key={c.hub} className="top-class" aria-labelledby={`top-${c.hub}`}>
                <h4 id={`top-${c.hub}`}>
                  {t.hubs[c.hub]}{" "}
                  <small>
                    top {c.rows.length} of {c.total}
                  </small>
                </h4>
                <ol>
                  {c.rows.map((r) => (
                    <li key={r.iata}>
                      <button
                        type="button"
                        className="top-row"
                        onClick={() => onAsk(r)}
                        title={`Ask about ${r.iata}${r.name ? ` (${r.name})` : ""}`}
                        aria-label={`Ask about ${r.iata}${r.name ? `, ${r.name}` : ""}: rank ${ranks.get(r.iata)} of ${c.total} ${t.hubs[c.hub]!.toLowerCase()}, score ${r.score}, ${t.groups[groupOf(r)]}`}
                      >
                        <span className="top-rank">{ranks.get(r.iata)}</span>
                        <strong>{r.iata}</strong>
                        <span className="top-name">{r.name}</span>
                        <span className="top-score">{r.score}</span>
                        <span className={`swatch swatch-${groupOf(r)}`} aria-hidden="true" />
                      </button>
                    </li>
                  ))}
                </ol>
              </section>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}
