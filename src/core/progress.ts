import type { AgentEvent } from "./events.js";
import type { Lang } from "./lang.js";

// What the page shows while a question is being answered: one short line per step, in the language of the question.
// Code writes every line from the tool's name, airport codes and a row count. Text the model chose (a query, a region name)
// is never shown: nothing the model wrote reaches the page before the number guard has seen the answer.

const LINES = {
  en: {
    start: "Reading the question",
    lookup: (codes: string) => (codes ? `Looking up ${codes}` : "Looking up an airport"),
    score: (rows?: number) => (rows ? `Scoring ${rows} airports` : "Scoring airports"),
    delays: (codes: string) => (codes ? `Checking delays at ${codes}` : "Checking delays"),
    routes: (codes: string) => (codes ? `Checking long-haul flights from ${codes}` : "Checking long-haul flights"),
    demand: (codes: string) => (codes ? `Checking demand signals at ${codes}` : "Checking demand signals"),
    calculate: "Calculating",
    writing: "Working on the answer",
    numbers: "Checking the numbers again",
    again: "Trying again",
    nextModel: "Trying the next model",
  },
  he: {
    start: "קורא את השאלה",
    lookup: (codes: string) => (codes ? `מאתר את ${codes}` : "מאתר שדה תעופה"),
    score: (rows?: number) => (rows ? `מדרג ${rows} שדות תעופה` : "מדרג שדות תעופה"),
    delays: (codes: string) => (codes ? `בודק עיכובים ב-${codes}` : "בודק עיכובים"),
    routes: (codes: string) => (codes ? `בודק טיסות ארוכות מ-${codes}` : "בודק טיסות ארוכות"),
    demand: (codes: string) => (codes ? `בודק סימני ביקוש ב-${codes}` : "בודק סימני ביקוש"),
    calculate: "מחשב",
    writing: "מכין את התשובה",
    numbers: "בודק שוב את המספרים",
    again: "מנסה שוב",
    nextModel: "מנסה את המודל הבא",
  },
} satisfies Record<Lang, unknown>;

/** The airport codes in a tool input ("SFO", "LAX, SNA"). Anything that is not three capital letters is left out. */
function codesIn(input: unknown): string {
  const o = (typeof input === "object" && input ? input : {}) as { airport?: unknown; airports?: unknown; query?: unknown };
  const named = [o.airport, o.query, ...(Array.isArray(o.airports) ? o.airports : [])];
  return named.filter((x) => typeof x === "string" && /^[A-Z]{3}$/.test(x)).join(", ");
}

/** The first line, sent before the first model call. */
export const progressStart = (lang: Lang): string => LINES[lang].start;

/** The line for one agent event, or undefined when the event is nothing a reader needs to see. */
export function progressLine(e: AgentEvent, lang: Lang): string | undefined {
  const t = LINES[lang];
  if (e.type === "results") return t.writing;
  if (e.type === "guard") return t.numbers;
  if (e.type === "retry") return e.after === "unverified" ? undefined : t.again; // the guard event has already said why
  if (e.type === "attempt") return e.outcome === "ok" ? undefined : t.nextModel;
  if (e.type !== "tool" || e.outcome !== "ok") return undefined;
  switch (e.name) {
    case "lookup_airport":
      return t.lookup(codesIn(e.input));
    case "score_airports":
      return t.score(e.rows);
    case "get_delay_stats":
      return t.delays(codesIn(e.input));
    case "get_route_mix":
      return t.routes(codesIn(e.input));
    case "get_unmet_demand_proxies":
      return t.demand(codesIn(e.input));
    case "calculate":
      return t.calculate;
    default:
      return undefined;
  }
}
