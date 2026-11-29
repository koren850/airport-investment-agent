import type { Labels } from "./labels.js";
import { locatorOf } from "./locator.js";
import { type Box, boxOf, LOWER_48, spotsOf, viewsOf } from "./mapView.js";
import type { Answer, RankedRow, ScoreFull } from "./types.js";

// The one map of the page is a stage: every answer gets a view on it. This file is the logic of that stage, with no React and no DOM:
// which airports an answer is about, what its view is called, which rows the map draws, and how a table row and a map dot find each other.

/** A value with listeners. The map and the tables talk through two of these, so a hover never re-renders the conversation. */
export interface Store<T> {
  get: () => T;
  set: (next: T) => void;
  subscribe: (heard: () => void) => () => void;
}
/** A store that starts at `first`. Setting a value that is `same` as the current one tells nobody. Listeners are called in the order they subscribed. */
export function createStore<T>(first: T, same: (a: T, b: T) => boolean = Object.is): Store<T> {
  let value = first;
  const listeners = new Set<() => void>();
  return {
    get: () => value,
    set(next) {
      if (same(value, next)) return;
      value = next;
      for (const heard of [...listeners]) heard();
    },
    subscribe(heard) {
      listeners.add(heard);
      return () => void listeners.delete(heard);
    },
  };
}

/** The airport under the pointer, and where the pointer is: a dot of the map, or a row of a list or table. */
export type Hover = { iata: string; from: "map" | "list" } | undefined;
/** Two hovers are the same when the airport and the side it came from are: staying on one dot or row is then not a change. */
export const sameHover = (a: Hover, b: Hover) => a?.iata === b?.iata && a?.from === b?.from;

/** The view of one answer on the map. */
export interface MapEntry {
  /** The place of the answer in the conversation. */
  id: number;
  label: string;
  /** The airports to mark: ringed, larger, named by code. Empty for a country-wide ranking, where nothing stands out. */
  focus: string[];
  /** Where the map goes. */
  box: Box | undefined;
  /** The answer's own rows (a ranking): the map draws these airports with the verdicts of this answer. */
  rows: RankedRow[];
}

/** "new-england" as "New England": a region id as a label. */
const titleCase = (s: string) =>
  s
    .split(/[-_ ]+/)
    .filter(Boolean)
    .map((w) => w[0]!.toUpperCase() + w.slice(1))
    .join(" ");

/** The airports of a view in a few characters: "SFO", "LAX vs SNA", "BOS, PVD +14". */
export function codesLabel(codes: string[], t: Pick<Labels, "versus">): string {
  if (codes.length <= 1) return codes[0] ?? "";
  if (codes.length === 2) return `${codes[0]} ${t.versus} ${codes[1]}`;
  return `${codes[0]}, ${codes[1]} +${codes.length - 2}`;
}

/** The name of a ranking's view: the region or state that was asked for, the airports that were named, or the whole country. */
export function rankingLabel(full: ScoreFull | undefined, t: Pick<Labels, "versus" | "viewAll">): string {
  const f = full?.filter ?? {};
  if (f.region) return titleCase(f.region);
  if (f.state) return f.state.toUpperCase();
  if (f.airports?.length) return codesLabel(f.airports, t);
  return t.viewAll;
}

/**
 * The view of an answer, or undefined when it names no airport that can be drawn (a refusal, plain arithmetic).
 * A ranking's view is its rows; any other answer's view is the airports its tools were asked about (locator.ts).
 */
export function entryOf(answer: Pick<Answer, "toolResults">, id: number, national: RankedRow[], t: Labels): MapEntry | undefined {
  const full = answer.toolResults.findLast((r) => r.name === "score_airports")?.result.full;
  const rows = full?.rows ?? [];
  if (rows.length) {
    const spots = spotsOf(rows);
    if (!spots.length) return undefined;
    const views = viewsOf(spots);
    const codes = spots.map((s) => s.row.iata);
    return { id, label: rankingLabel(full, t), focus: views.national ? [] : codes, box: views.home, rows };
  }
  const where = locatorOf(answer.toolResults, national);
  const spots = spotsOf(where.rows);
  if (!spots.length) return undefined;
  return { id, label: codesLabel(where.asked, t), focus: spots.map((s) => s.row.iata), box: boxOf(spots), rows: [] };
}

/** Where the map is without an answer: the lower 48, with Alaska, Hawaii and Puerto Rico one button away. */
export const NATIONAL_BOX = LOWER_48;

/**
 * The view history of a conversation: one view per answer that has one, in the order asked. An answer without a view (a refusal)
 * leaves no chip, and the others keep the number of their place in the conversation.
 */
export const historyOf = (
  answers: Pick<Answer, "toolResults" | "lang">[],
  national: RankedRow[],
  labels: (lang: Answer["lang"]) => Labels,
) => answers.flatMap((a, i) => entryOf(a, i, national, labels(a.lang)) ?? []);

/**
 * The rows the map draws: every airport of the national overview, and over them the rows of the active answer - its verdicts are the
 * ones of its own weights (a what-if, or the sliders), and an airport the overview does not have still gets its dot.
 */
export function stageRows(national: RankedRow[], own: RankedRow[] = []): RankedRow[] {
  if (!own.length) return national;
  const mine = new Map(own.map((r) => [r.iata, r]));
  const known = new Set(national.map((r) => r.iata));
  return [
    ...national.map((r) => {
      const o = mine.get(r.iata);
      return o ? { ...r, ...o, lat: o.lat ?? r.lat, lon: o.lon ?? r.lon, name: o.name ?? r.name } : r;
    }),
    ...own.filter((r) => !known.has(r.iata)),
  ];
}

/** The top and bottom edges of a box on screen. */
interface Span {
  top: number;
  bottom: number;
}
/**
 * A dot was hovered: how far to scroll the conversation so that its table row is in view. Never more than the row needs, and only
 * for a row that is partly in view or within `near` pixels of the panel's edge: a row further up or down the conversation stays
 * where it is, and so does the reader.
 */
export function revealBy(row: Span, view: Span, margin = 12, near = 96): number {
  if (row.bottom <= view.top - near || row.top >= view.bottom + near) return 0; // too far away to be what the reader is looking at
  if (row.bottom - row.top > view.bottom - view.top - 2 * margin) return 0; // no room for the row at all
  if (row.top < view.top + margin) return row.top - (view.top + margin);
  if (row.bottom > view.bottom - margin) return row.bottom - (view.bottom - margin);
  return 0;
}

/** A number on its way from `from` to `to`: where it is after `elapsed` of `duration`, slowing down at the end (the KPI count-up). */
export function countAt(from: number, to: number, elapsed: number, duration: number): number {
  if (duration <= 0 || elapsed >= duration) return to;
  const p = Math.max(0, elapsed / duration);
  return Math.round(from + (to - from) * (1 - (1 - p) ** 3));
}

/** The text of a figure on its way: the sign only once there is something to sign (never "+0"). */
export const countText = (n: number, prefix: string) => `${n > 0 ? prefix : ""}${n.toLocaleString("en-US")}`;
