import type { Weights } from "../../src/core/scoring/config";
import { cliLine, safeWeights, type Scope, WEIGHT_KEYS, WEIGHT_LABELS } from "./rerank";

const pct = (x: number) => Math.round(x * 100);

export function WeightSliders({ weights, serverWeights, changed, onChange, onReset, scope }: { scope: Scope; weights: Weights; serverWeights: Weights; changed: boolean; onChange: (w: Weights) => void; onReset: () => void }) {
  const shown = safeWeights(weights, serverWeights);
  const usable = WEIGHT_KEYS.some((k) => k !== "size" && weights[k] > 0);
  return (
    <fieldset style={{ border: "1px solid #ccc", borderRadius: 6, margin: "8px 0", padding: "6px 12px" }}>
      <legend>Score weights</legend>
      <div style={{ display: "flex", gap: 16, flexWrap: "wrap" }}>
        {WEIGHT_KEYS.map((k) => (
          <label key={k} style={{ display: "flex", flexDirection: "column", fontSize: 13, minWidth: 130 }}>
            {WEIGHT_LABELS[k]}: {pct(shown[k])}%
            <input type="range" min={0} max={1} step={0.05} value={weights[k]} onChange={(e) => onChange({ ...weights, [k]: Number(e.target.value) })} />
            <small style={{ color: "#555" }}>default {pct(serverWeights[k])}%</small>
          </label>
        ))}
      </div>
      <p style={{ fontSize: 13, margin: "6px 0 0" }}>
        Re-ranked in your browser with the same code the server and CLI use - no model call.{" "}
        <button type="button" onClick={onReset} disabled={!changed}>Reset</button>
      </p>
      <p style={{ fontSize: 12, margin: "4px 0 0", color: "#555" }}>
        Weights are re-scaled to 100%.{!usable && " Growth, pressure, scale and mix are all 0, so the starting weights are used."}
      </p>
      {changed && <p style={{ fontSize: 12, margin: "4px 0 0" }}>Same ranking from the terminal: <code>{cliLine(weights, scope)}</code></p>}
    </fieldset>
  );
}
