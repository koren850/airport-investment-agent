import { FLAGS, PARTS, SIZE_PRIOR, VERDICT, type Flag, type Hub, type Input, type Part, type Weights } from "../../src/core/scoring/config";
import { safeWeights, scoreRow, WEIGHT_LABELS } from "./rerank";
import type { ScoreResult } from "../../src/core/scoring/score";
import { groupOf } from "./mapGroups";
import type { RankedRow } from "./types";

const INPUT_LABELS: Record<Input, string> = {
  cagr19: "Boardings growth since 2019 (per year)",
  cagr2y: "Boardings growth, last 2 years (per year)",
  tafCagr: "FAA forecast growth to 2035 (per year)",
  loadFactor: "Load factor",
  upgauge: "Seats per flight vs 2019 (change)",
  peakRatio: "Annual boardings / peak month",
  enpl: "Boardings 2025",
  topShare: "Top airline share of seats",
};
const PERCENT: Input[] = ["cagr19", "cagr2y", "tafCagr", "loadFactor", "upgauge", "topShare"];
const raw = (k: Input, v?: number) =>
  v === undefined ? "n/a" : k === "enpl" ? v.toLocaleString("en-US") : PERCENT.includes(k) ? `${(v * 100).toFixed(1)}%` : v.toFixed(2);
const parts = Object.keys(PARTS) as Part[];
// [heading, a number column]
const HEADS: [string, boolean][] = [
  ["Part", false],
  ["Inputs: value, percentile among same-size airports", false],
  ["Sub-score", true],
  ["Weight", true],
  ["Contribution", true],
];

/** Why the verdict is what it is, by the rule id the scoring returned (C6). */
function why(r: ScoreResult): string {
  const m = r.multiplier.toFixed(2);
  switch (r.rule) {
    case "insufficient_data":
      return `confidence ${Math.round(r.confidence * 100)}% is under ${VERDICT.minConfidence * 100}%: not ranked`;
    case "law":
      return `a legal limit applies and multiplier ${m} is ${VERDICT.notTerminalBelow} or under: the constraint decides the verdict`;
    case "airside":
    case "recent_project":
    case "not_now":
      return `multiplier ${m} is under ${VERDICT.notTerminalBelow}: constraints decide the verdict`;
    case "strong":
      return `score ${r.score} is at least ${VERDICT.strong} and multiplier ${m} at least ${VERDICT.strongMinMultiplier}`;
    case "strong_dampened":
      return `score ${r.score} is at least ${VERDICT.strong}, but multiplier ${m} is under ${VERDICT.strongMinMultiplier}, so it is not called strong`;
    case "watch":
      return `score ${r.score} is ${VERDICT.watch}-${VERDICT.strong - 1}`;
    case "low":
      return `score ${r.score} is under ${VERDICT.watch}`;
  }
}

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
}: {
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
  return (
    <section aria-label={`Score breakdown for ${row.iata}`} className="breakdown">
      <div className="breakdown-head">
        <h3>
          {row.iata} <small>{row.name}</small>: <span className="breakdown-score">{r.score ?? "not ranked"}</span>
          {r.low !== undefined && (
            <small>
              {" "}
              (range {r.low}-{r.high})
            </small>
          )}
        </h3>
        <button type="button" className="btn btn-sm" onClick={onClose}>
          Close
        </button>
      </div>
      <p>
        Confidence {Math.round(r.confidence * 100)}% (data completeness only). Verdict:{" "}
        <span className={`pill pill-${groupOf(r)}`}>{r.verdict}</span> - {why(r)}.
      </p>

      <div className="table-scroll">
        <table className="data-table">
          <caption>Base score = weighted mean of the sub-scores</caption>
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
            {parts.map((p) => {
              const sub = r.subs[p];
              return (
                <tr key={p}>
                  <td>{WEIGHT_LABELS[p]}</td>
                  <td>
                    {PARTS[p].map((k) => (
                      <div key={k}>
                        {INPUT_LABELS[k]}: {raw(k, m[k])}, {m.pct[k] === undefined ? "missing" : `percentile ${Math.round(m.pct[k]!)}`}
                        {k === "topShare" && " (inverted: a high share scores low)"}
                      </div>
                    ))}
                  </td>
                  <td className="num">{sub === undefined ? "n/a" : sub.toFixed(1)}</td>
                  <td className="num">{Math.round(w[p] * 100)}%</td>
                  <td className="num">
                    {sub === undefined ? (
                      "left out"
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
              <td>{WEIGHT_LABELS.size}</td>
              <td>Judgement by hub class {row.hub}, not data (not in confidence)</td>
              <td className="num">{prior}</td>
              <td className="num">{Math.round(w.size * 100)}%</td>
              <td className="num">
                <div className="contrib">
                  <Bar value={contribution(w.size, prior)} /> {contribution(w.size, prior).toFixed(1)}
                </div>
              </td>
            </tr>
            <tr className="total">
              <td colSpan={4}>Base (sum of contributions)</td>
              <td className="num">{r.base.toFixed(1)}</td>
            </tr>
          </tbody>
        </table>
      </div>

      <h4>
        Multiplier {r.multiplier.toFixed(2)}: score = base x multiplier = {r.score ?? "n/a"}
      </h4>
      {flags.length === 0 ? (
        <p>No flags apply: factor 1.</p>
      ) : (
        <ul>
          {flags.map((f) => {
            const reported = r.reported.includes(f);
            return (
              <li key={f}>
                <code>{f}</code>: factor {reported ? 1 : FLAGS[f].x}
                {reported && " (reported, unverified seed fact: shown but does not move the score)"} - {FLAGS[f].reason}
              </li>
            );
          })}
        </ul>
      )}
    </section>
  );
}
