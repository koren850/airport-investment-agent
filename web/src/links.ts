import type { RankedRow } from "./types";
import { createStore, type Hover, sameHover } from "./stage";

// What the map pane and the conversation tell each other, outside React state: a hover is many events a second, and none of them
// may draw the conversation again. The map and the tables listen here and touch only their own few elements.

/** The airport under the pointer (a dot, a table row, a row of a top list). */
export const hover = createStore<Hover>(undefined, sameHover);

/** A dot of the map was clicked: the table of the answer on show opens that row. `n` makes two clicks on the same dot two events. */
export const opened = createStore<{ answer: number; iata: string; n: number } | undefined>(undefined);

/** The rows of an answer after its weight sliders moved, by the answer's place: the map draws the verdicts the table shows. */
export const reranked = createStore<ReadonlyMap<number, RankedRow[]>>(new Map());
/** Store the re-ranked rows of an answer, or forget them (`undefined`). A new Map each time, so listeners see a change; forgetting what is not stored tells nobody. */
export function setReranked(answer: number, rows: RankedRow[] | undefined) {
  const now = reranked.get();
  if (!rows && !now.has(answer)) return;
  const next = new Map(now);
  if (rows) next.set(answer, rows);
  else next.delete(answer);
  reranked.set(next);
}
