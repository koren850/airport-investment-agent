// The weight sliders of a ranking (Ranking.tsx): the reader moves a weight and the table is scored again in the browser.
import { useId } from "react";
import type { Weights } from "../../src/core/scoring/config";
import { WEIGHTS } from "../../src/core/scoring/config";
import { CliChip } from "./CliChip";
import type { Labels } from "./labels";
import { cliLine, safeWeights, type Scope, WEIGHT_KEYS, weightNote } from "./rerank";

const pct = (x: number) => Math.round(x * 100);

/**
 * One slider per weight. The percentages shown are the weights scaled to sum 1; with no part weight above 0 nothing can be scored,
 * so the server's weights are shown and a note is added. The note under each slider gives the production weight, or what the
 * question asked for. Once a weight has changed, the CLI line that gives the same ranking is offered for copying.
 */
export function WeightSliders({
  weights,
  serverWeights,
  changed,
  onChange,
  onReset,
  scope,
  t,
}: {
  scope: Scope;
  t: Labels;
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
      <legend>{t.weightsLegend}</legend>
      <div className="weights-grid">
        {WEIGHT_KEYS.map((k) => (
          <label key={k} className="weight">
            <span className="weight-top">
              <span>{t.weights[k]}</span>
              <output htmlFor={`${uid}-${k}`} dir="ltr">
                {pct(shown[k])}%
              </output>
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
            <small>{weightNote(k, safeWeights(serverWeights, WEIGHTS), WEIGHTS, t)}</small>
          </label>
        ))}
      </div>
      <div className="weights-foot">
        <span>
          {t.weightsFoot}
          {!usable && ` ${t.weightsUnusable}`}
        </span>
        <button type="button" className="btn btn-sm" onClick={onReset} disabled={!changed}>
          {t.reset}
        </button>
      </div>
      {changed && (
        <div className="cli">
          <span>{t.rankingTerminal}</span>
          <CliChip line={cliLine(weights, scope)} copy={t.copy} copied={t.copied} />
        </div>
      )}
    </fieldset>
  );
}
