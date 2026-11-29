// Progress lines for the page: turns agent events into the short status lines shown while a question is being answered.

import type { AgentEvent } from "./events.js";
import type { Lang } from "./lang.js";

// What the page shows while a question is being answered: one short line per step, in the language of the question.
// Code writes every line from the tool's name and from the tool's result: the airport codes it returned and a row count.
// Nothing the model typed (a query, a region name, a code) is shown: its words reach the page only after the number guard.

const LINES = {
  en: {
    start: "Reading the question",
    lookup: (codes: string) => (codes ? `Looking up ${codes}` : "Looking up an airport"),
    score: (rows?: number) => (rows === 1 ? "Scoring 1 airport" : rows ? `Scoring ${rows} airports` : "Scoring airports"),
    delays: (codes: string) => (codes ? `Checking delays at ${codes}` : "Checking delays"),
    routes: (codes: string) => (codes ? `Checking long-haul flights from ${codes}` : "Checking long-haul flights"),
    demand: (codes: string) => (codes ? `Checking demand signals at ${codes}` : "Checking demand signals"),
    calculate: "Calculating",
    writing: "Working on the answer",
    numbers: "Checking the numbers again",
    again: "Trying again",
    nextModel: "Trying the next model",
    more: (n: number) => ` and ${n} more`,
  },
  he: {
    start: "קורא את השאלה",
    lookup: (codes: string) => (codes ? `מאתר את ${codes}` : "מאתר שדה תעופה"),
    score: (rows?: number) => (rows === 1 ? "מדרג שדה תעופה אחד" : rows ? `מדרג ${rows} שדות תעופה` : "מדרג שדות תעופה"),
    delays: (codes: string) => (codes ? `בודק עיכובים ב-${codes}` : "בודק עיכובים"),
    routes: (codes: string) => (codes ? `בודק טיסות ארוכות מ-${codes}` : "בודק טיסות ארוכות"),
    demand: (codes: string) => (codes ? `בודק סימני ביקוש ב-${codes}` : "בודק סימני ביקוש"),
    calculate: "מחשב",
    writing: "מכין את התשובה",
    numbers: "בודק שוב את המספרים",
    again: "מנסה שוב",
    nextModel: "מנסה את המודל הבא",
    more: (n: number) => ` ועוד ${n}`,
  },
} satisfies Record<Lang, unknown>;

const SHOWN = 3; // airport codes named in one line; the rest are counted ("LAX, SNA, SFO and 2 more")

/** The first line, sent before the first model call. */
export const progressStart = (lang: Lang): string => LINES[lang].start;

/** The line for one agent event, or undefined when the event is nothing a reader needs to see. */
export function progressLine(e: AgentEvent, lang: Lang): string | undefined {
  const t = LINES[lang];
  if (e.type === "results") return t.writing;
  if (e.type === "guard") return e.blocked ? t.numbers : undefined; // a watch-mode flag re-checks nothing
  if (e.type === "retry") return e.after === "unverified" ? undefined : t.again; // the guard event has already said why
  if (e.type === "attempt") return e.outcome === "ok" ? undefined : t.nextModel;
  if (e.type !== "tool" || e.outcome !== "ok") return undefined;
  const all = e.codes ?? []; // from the tool result (the database), not from the model's input
  const codes = all.slice(0, SHOWN).join(", ") + (all.length > SHOWN ? t.more(all.length - SHOWN) : "");
  switch (e.name) {
    case "lookup_airport":
      return t.lookup(codes);
    case "score_airports":
      return t.score(e.rows);
    case "get_delay_stats":
      return t.delays(codes);
    case "get_route_mix":
      return t.routes(codes);
    case "get_unmet_demand_proxies":
      return t.demand(codes);
    case "calculate":
      return t.calculate;
    default:
      return undefined;
  }
}
