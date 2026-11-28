import { useId } from "react";
import type { Weights } from "../../src/core/scoring/config";
import { WEIGHTS } from "../../src/core/scoring/config";
import { CliChip } from "./CliChip";
import { cliLine, safeWeights, type Scope, WEIGHT_KEYS, WEIGHT_LABELS, weightNote } from "./rerank";

const pct = (x: number) => Math.round(x * 100);

export function WeightSliders({
  weights,
  serverWeights,
  changed,
  onChange,
  onReset,
  scope,
}: {
  scope: Scope;
  weights: Weights;
  serverWeights: Weights;
  changed: boolean;
  onChange: (w: Weights) => void;
  onReset: () => void;
}) {
  const uid = useId();
  const shown = safeWeights(weights, serverWeights);
  const usable = WEIGHT_KEYS.some((k) => k !== "size" && weights[k] > 0);
  return (
    <fieldset className="weights">
      <legend>Score weights</legend>
      <div className="weights-grid">
        {WEIGHT_KEYS.map((k) => (
          <label key={k} className="weight">
            <span className="weight-top">
              <span>{WEIGHT_LABELS[k]}</span>
              <output htmlFor={`${uid}-${k}`}>{pct(shown[k])}%</output>
            </span>
            <input
              type="range"
              id={`${uid}-${k}`}
              name={`weight-${k}`}
              min={0}
              max={1}
              step={0.05}
              value={weights[k]}
              onChange={(e) => onChange({ ...weights, [k]: Number(e.target.value) })}
            />
            <small>{weightNote(k, safeWeights(serverWeights, WEIGHTS), WEIGHTS)}</small>
          </label>
        ))}
      </div>
      <div className="weights-foot">
        <span>
          Re-ranked in your browser with the same code the server and CLI use - no model call. Weights are re-scaled to 100%.
          {!usable && " Growth, pressure, scale and mix are all 0, so the starting weights are used."}
        </span>
        <button type="button" className="btn btn-sm" onClick={onReset} disabled={!changed}>
          Reset
        </button>
      </div>
      {changed && (
        <div className="cli">
          <span>Same ranking from the terminal:</span>
          <CliChip line={cliLine(weights, scope)} />
        </div>
      )}
    </fieldset>
  );
}
