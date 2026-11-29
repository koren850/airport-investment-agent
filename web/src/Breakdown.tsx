// The score breakdown that opens under a row of the ranking table: each part's inputs, sub-score, weight and contribution,
// then the multiplier and the flags behind it. Scored in the browser, at the weights the sliders now hold.
import { FLAGS, PARTS, SIZE_PRIOR, VERDICT, type Flag, type Hub, type Input, type Part, type Weights } from "../../src/core/scoring/config";
import type { Labels } from "./labels";
import { safeWeights, scoreRow } from "./rerank";
import type { ScoreResult } from "../../src/core/scoring/score";
import { groupOf } from "./mapGroups";
import type { RankedRow } from "./types";

/** The inputs that are stored as fractions and shown as percentages. */
const PERCENT: Input[] = ["cagr19", "cagr2y", "tafCagr", "loadFactor", "upgauge", "topShare"];
/** One raw input as text: boardings with thousands separators, a PERCENT input as a percentage, anything else to two decimals; `na` when it is missing. */
const raw = (k: Input, v: number | undefined, na: string) =>
  v === undefined ? na : k === "enpl" ? v.toLocaleString("en-US") : PERCENT.includes(k) ? `${(v * 100).toFixed(1)}%` : v.toFixed(2);
const parts = Object.keys(PARTS) as Part[];
/** Why the verdict is what it is, by the rule id the scoring returned (C6). */
function why(r: ScoreResult, t: Labels): string {
  const m = r.multiplier.toFixed(2);
  switch (r.rule) {
    case "insufficient_data":
      return t.whyInsufficient(Math.round(r.confidence * 100), VERDICT.minConfidence * 100);
    case "law":
      return t.whyLaw(m, VERDICT.notTerminalBelow);
    case "airside":
    case "recent_project":
    case "not_now":
      return t.whyConstraint(m, VERDICT.notTerminalBelow);
    case "strong":
      return t.whyStrong(r.score, VERDICT.strong, m, VERDICT.strongMinMultiplier);
    case "strong_dampened":
      return t.whyDampened(r.score, VERDICT.strong, m, VERDICT.strongMinMultiplier);
    case "watch":
      return t.whyWatch(r.score, VERDICT.watch, VERDICT.strong - 1);
    case "low":
      return t.whyLow(r.score, VERDICT.watch);
  }
}

/** A bar filled to `value` out of `max`, never past full. For the eye only: the number next to it is what is read. */
const Bar = ({ value, max = 100 }: { value: number; max?: number }) => (
  <div className="bar" aria-hidden="true">
    <div className="bar-fill" style={{ width: `${Math.min(100, (value / max) * 100)}%` }} />
  </div>
);

/** How one airport's score is made, from the stored percentiles and the weights now in effect. */
export function Breakdown({
  row,
  weights,
  fallback,
  onClose,
  t,
}: {
  t: Labels;
  row: RankedRow;
  weights: Weights;
  fallback: Weights;
  onClose: () => void;
}) {
  const r = scoreRow(row, weights, fallback);
  const m = row.metrics;
  if (!r || !m) return null;
  const w = safeWeights(weights, fallback);
  const have = parts.filter((p) => r.subs[p] !== undefined);
  const denom = have.reduce((s, p) => s + w[p], 0) + w.size;
  const prior = SIZE_PRIOR[row.hub as Hub];
  const contribution = (weight: number, value: number) => (weight * value) / denom;
  const flags = r.flags as Flag[];
  // [heading, a number column]
  const heads: [string, boolean][] = [
    [t.headPart, false],
    [t.headInputs, false],
    [t.headSub, true],
    [t.headWeight, true],
    [t.headContribution, true],
  ];
  return (
    <section aria-label={t.breakdownFor(row.iata)} className="breakdown">
      <div className="breakdown-head">
        <h3>
          <bdi>
            {row.iata} <small>{row.name}</small>
          </bdi>
          : <span className="breakdown-score">{r.score ?? t.notRanked}</span>
          {r.low !== undefined && (
            <small>
              {" "}
              ({t.range} <bdi>{`${r.low}-${r.high}`}</bdi>)
            </small>
          )}
        </h3>
        <button type="button" className="btn btn-sm" onClick={onClose}>
          {t.close}
        </button>
      </div>
      <p>
        {t.confidenceLine(Math.round(r.confidence * 100))} <span className={`pill pill-${groupOf(r)}`}>{t.verdict(r.rule, r.verdict)}</span>{" "}
        - {why(r, t)}.
      </p>

      <div className="table-scroll">
        <table className="data-table">
          <caption>{t.baseCaption}</caption>
          <thead>
            <tr>
              {heads.map(([h, numeric]) => (
                <th key={h} scope="col" className={numeric ? "num" : undefined}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {parts.map((p) => {
              const sub = r.subs[p];
              return (
                <tr key={p}>
                  <td>{t.weights[p]}</td>
                  <td>
                    {PARTS[p].map((k) => (
                      <div key={k}>
                        {t.inputs[k]}: <bdi dir="ltr">{raw(k, m[k], t.na)}</bdi>,{" "}
                        {m.pct[k] === undefined ? t.missing : t.percentile(Math.round(m.pct[k]!))}
                        {k === "topShare" && ` ${t.inverted}`}
                      </div>
                    ))}
                  </td>
                  <td className="num">{sub === undefined ? t.na : sub.toFixed(1)}</td>
                  <td className="num">{Math.round(w[p] * 100)}%</td>
                  <td className="num">
                    {sub === undefined ? (
                      t.leftOut
                    ) : (
                      <div className="contrib">
                        <Bar value={contribution(w[p], sub)} /> {contribution(w[p], sub).toFixed(1)}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
            <tr>
              <td>{t.weights.size}</td>
              <td>{t.sizeJudgement(row.hub)}</td>
              <td className="num">{prior}</td>
              <td className="num">{Math.round(w.size * 100)}%</td>
              <td className="num">
                <div className="contrib">
                  <Bar value={contribution(w.size, prior)} /> {contribution(w.size, prior).toFixed(1)}
                </div>
              </td>
            </tr>
            <tr className="total">
              <td colSpan={4}>{t.baseTotal}</td>
              <td className="num">{r.base.toFixed(1)}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h4>{t.multiplierLine(r.multiplier.toFixed(2), String(r.score ?? t.na))} </h4>
      {flags.length === 0 ? (
        <p>{t.noFlags}</p>
      ) : (
        <ul>
          {flags.map((f) => {
            const reported = r.reported.includes(f);
            return (
              <li key={f}>
                <strong>{t.flags[f]}</strong> (<code dir="ltr">{f}</code>): {t.factor} {reported ? 1 : FLAGS[f].x}
                {reported && ` ${t.reportedFact}`} - <bdi>{t.flagWhy[f]}</bdi>
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
