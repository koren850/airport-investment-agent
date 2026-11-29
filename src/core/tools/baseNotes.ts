// The fixed assumption lines the tools attach to their results.

import { DATA_YEAR, OTP_WINDOW_LABEL } from "../data/period.js";
import { DELAY_TIE_POINTS } from "../scoring/config.js";

// The two lines every tool result carries: data dates and scope. One copy, so no tool can forget them.
export const BASE = [
  `Data dates: FAA boardings CY${DATA_YEAR}; T-100 flights CY${DATA_YEAR}; on-time data ${OTP_WINDOW_LABEL}; FAA forecast issued Mar 2026 (fiscal years).`,
  "US airports only, passenger terminals only. The FAA counts boardings (enplanements): passengers getting on a plane. 'Total passengers' counts arrivals too and is about twice the boardings.",
];

/** A writing instruction inside an assumption line. The model needs it where it reads the result; a reader of the page does not. */
const FOR_MODEL = " (write it as 'N of 100')";
/** An assumption line as the page shows it: without the words meant for the model. */
export const forReader = (line: string): string => line.replace(FOR_MODEL, "");

// Fixed lines of single tools. They are here, not inside the tools, so the page can key its Hebrew wording on the same text (web/src/labels.ts).
// A reader sees these lines: they name things in plain words, never by a field name of the result (`ties`, `delay.temporaryEvent`).
export const NOTES = {
  delayTie: `Delay rates less than ${DELAY_TIE_POINTS} percentage points apart are a tie: a gap that small is not a real difference. Ties are pairwise: A tied with B and B tied with C does not make A tied with C.`,
  delayRate:
    "Delay rate = flights that departed or arrived 15+ minutes late / flights not cancelled. Reporting carriers only; the delay cause cannot separate runway from weather exactly.",
  congestionIndex: `The congestion index is a value from 0 to 100${FOR_MODEL}, built from percentiles among the large and medium hubs. It is operational only (delays, flights per runway, load factor). Caps and curfews are listed next to it, never inside it.`,
  unmetBound: "Unmet demand cannot be observed. The peer gap is an upper bound: it also contains weak demand, not only missing capacity.",
  unmetFlags:
    "Flags and notes come from the data (delays, runway) and from the hand-made seed list; each note says if it is verified, and 'reported' items are not.",
  temporaryEvent:
    "Temporary event: part of the 12-month delay window is a one-off event, so the delay figures overstate a lasting constraint.",
} as const;
