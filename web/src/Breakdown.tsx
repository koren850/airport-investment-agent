import { FLAGS, PARTS, SIZE_PRIOR, VERDICT, type Flag, type Input, type Part, type Weights } from "../../src/core/scoring/config";
import { safeWeights, scoreRow, WEIGHT_LABELS } from "./rerank";
import type { Row } from "./types";

const INPUT_LABELS: Record<Input, string> = {
  cagr19: "Boardings growth since 2019 (per year)", cagr2y: "Boardings growth, last 2 years (per year)", tafCagr: "FAA forecast growth to 2035 (per year)",
  loadFactor: "Load factor", upgauge: "Seats per flight vs 2019 (change)", peakRatio: "Annual boardings / peak month", enpl: "Boardings 2025", topShare: "Top airline share of seats",
};
const PERCENT: Input[] = ["cagr19", "cagr2y", "tafCagr", "loadFactor", "upgauge", "topShare"];
const raw = (k: Input, v?: number) => (v === undefined ? "n/a" : k === "enpl" ? v.toLocaleString("en-US") : PERCENT.includes(k) ? `${(v * 100).toFixed(1)}%` : v.toFixed(2));
const parts = Object.keys(PARTS) as Part[];
const cell = { padding: "2px 8px", textAlign: "left", verticalAlign: "top" } as const;

/** Which verdict rule fired, in the order of the C6 rules. */
function rule(score: number | null, conf: number, mult: number): string {
  if (conf < VERDICT.minConfidence || score === null) return `confidence ${Math.round(conf * 100)}% is under ${VERDICT.minConfidence * 100}%: not ranked`;
  if (mult < VERDICT.notTerminalBelow) return `multiplier ${mult.toFixed(2)} is under ${VERDICT.notTerminalBelow}: constraints decide the verdict`;
  if (score >= VERDICT.strong && mult >= VERDICT.strongMinMultiplier) return `score ${score} is at least ${VERDICT.strong} and multiplier ${mult.toFixed(2)} at least ${VERDICT.strongMinMultiplier}`;
  return score >= VERDICT.watch ? `score ${score} is ${VERDICT.watch}-${VERDICT.strong - 1} (or multiplier under ${VERDICT.strongMinMultiplier})` : `score ${score} is under ${VERDICT.watch}`;
}

const Bar = ({ value, max = 100 }: { value: number; max?: number }) => (
  <div style={{ background: "#e5e5e5", height: 8, width: 120 }}><div style={{ background: "#2a6fdb", height: 8, width: `${Math.min(100, (value / max) * 100)}%` }} /></div>
);

/** How one airport's score is made, from the stored percentiles and the weights now in effect. */
export function Breakdown({ row, weights, onClose }: { row: Row; weights: Weights; onClose: () => void }) {
  const r = scoreRow(row, weights);
  const m = row.metrics;
  if (!r || !m) return null;
  const w = safeWeights(weights);
  const have = parts.filter((p) => r.subs[p] !== undefined);
  const denom = have.reduce((s, p) => s + w[p], 0) + w.size;
  const contribution = (weight: number, value: number) => (weight * value) / denom;
  const flags = r.flags as Flag[];
  return (
    <section aria-label={`Score breakdown for ${row.iata}`} style={{ border: "1px solid #2a6fdb", borderRadius: 6, padding: 12, margin: "8px 0", fontSize: 14 }}>
      <button onClick={onClose} style={{ float: "right" }}>Close</button>
      <h3 style={{ margin: 0 }}>{row.iata} <small>{row.name}</small>: {r.score ?? "not ranked"}{r.low !== undefined && <> (range {r.low}-{r.high})</>}</h3>
      <p style={{ margin: "4px 0" }}>Confidence {Math.round(r.confidence * 100)}% (data completeness only). Verdict: <strong>{r.verdict}</strong> - {rule(r.score, r.confidence, r.multiplier)}.</p>

      <table style={{ borderCollapse: "collapse", width: "100%" }}>
        <caption style={{ textAlign: "left", fontWeight: 600 }}>Base score = weighted mean of the sub-scores</caption>
        <thead><tr>{["Part", "Inputs: value, percentile among same-size airports", "Sub-score", "Weight", "Contribution"].map((h) => <th key={h} style={cell}>{h}</th>)}</tr></thead>
        <tbody>
          {parts.map((p) => {
            const sub = r.subs[p];
            return (
              <tr key={p} style={{ borderTop: "1px solid #ddd" }}>
                <td style={cell}>{WEIGHT_LABELS[p]}</td>
                <td style={cell}>
                  {PARTS[p].map((k) => (
                    <div key={k}>{INPUT_LABELS[k]}: {raw(k, m[k])}, {m.pct[k] === undefined ? "missing" : `percentile ${Math.round(m.pct[k]!)}`}{k === "topShare" && " (inverted: a high share scores low)"}</div>
                  ))}
                </td>
                <td style={cell}>{sub === undefined ? "n/a" : sub.toFixed(1)}</td>
                <td style={cell}>{Math.round(w[p] * 100)}%</td>
                <td style={cell}>{sub === undefined ? "left out" : <><Bar value={contribution(w[p], sub)} /> {contribution(w[p], sub).toFixed(1)}</>}</td>
              </tr>
            );
          })}
          <tr style={{ borderTop: "1px solid #ddd" }}>
            <td style={cell}>{WEIGHT_LABELS.size}</td>
            <td style={cell}>Judgement by hub class {row.hub}, not data (not in confidence)</td>
            <td style={cell}>{SIZE_PRIOR[row.hub as keyof typeof SIZE_PRIOR]}</td>
            <td style={cell}>{Math.round(w.size * 100)}%</td>
            <td style={cell}><Bar value={contribution(w.size, SIZE_PRIOR[row.hub as keyof typeof SIZE_PRIOR])} /> {contribution(w.size, SIZE_PRIOR[row.hub as keyof typeof SIZE_PRIOR]).toFixed(1)}</td>
          </tr>
          <tr style={{ borderTop: "2px solid #999", fontWeight: 600 }}><td style={cell} colSpan={4}>Base (sum of contributions)</td><td style={cell}>{r.base.toFixed(1)}</td></tr>
        </tbody>
      </table>

      <h4 style={{ margin: "8px 0 4px" }}>Multiplier {r.multiplier.toFixed(2)}: score = base x multiplier = {r.score ?? "n/a"}</h4>
      {flags.length === 0 ? <p style={{ margin: 0 }}>No flags apply: factor 1.</p> : (
        <ul style={{ margin: 0 }}>
          {flags.map((f) => {
            const reported = r.reported.includes(f);
            return <li key={f}><code>{f}</code>: factor {reported ? 1 : FLAGS[f].x}{reported && " (reported, unverified seed fact: shown but does not move the score)"} - {FLAGS[f].reason}</li>;
          })}
        </ul>
      )}
    </section>
  );
}
