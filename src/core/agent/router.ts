import { REGIONS, stateCode } from "../data/regions.js";
import { aliasOf, metroOf } from "../tools/lookupAirport.js";

// When no model answered, the code still answers what it can. Keywords pick one deterministic tool, lookup_airport resolves the airports
// the question names (codes, names and cities), and data mode prints the result as plain lines. No explanation: that needs a model.

/** Runs a tool; `keep` puts the result into the reply. Undefined when the tool refused, failed or ran out of time. */
type RunTool = (name: string, input: unknown, keep: boolean) => Promise<Record<string, unknown> | undefined>;

// First match wins: "long haul demand" is a route question, "compare delays in the west" is a delay question.
const ROUTES: [RegExp, string][] = [
  [/long[- ]?haul|טווח ארוך|ארוכות/i, "get_route_mix"],
  [/unmet|demand|ביקוש/i, "get_unmet_demand_proxies"],
  [/delay|congest|compar|on[- ]time|עיכוב|עומס|השוו/i, "get_delay_stats"],
  [/rank|candidate|invest|expan|best|top\b|region|\bstate\b|דירוג|דרג|מועמד|אזור|מדינה/i, "score_airports"],
];
const NATIONWIDE = /rank|candidate|invest|expan|דירוג|דרג|מועמד/i; // these ask for a ranking even with no place named

// Three capital letters that are words, not airports, in a question ("THE", "USA"); some are real IATA codes of small airports.
const NOT_AIRPORTS = new Set([
  "THE",
  "AND",
  "FOR",
  "ALL",
  "ANY",
  "NOT",
  "BUT",
  "HOW",
  "WHY",
  "WHO",
  "USA",
  "FAA",
  "CEO",
  "SUN",
  "CAN",
  "TOP",
]);
const SMALL_WORDS = new Set(["the", "a", "an", "in", "at", "of", "to", "is", "and", "or", "us", "this", "that", "which", "international"]);
const NAMED_MAX = 3; // airports whose basic facts are shown
const NAMED_TRIED = 8; // lookups at most

interface Match {
  iata: string;
  name: string;
  municipality: string | null;
  hub: string | null;
}

/** What may be an airport, in the order the question says it: codes, capitalised names ("Bradley", "Santa Ana"), and the words before "airport". */
function candidates(message: string): { text: string; at: number }[] {
  const found = (re: RegExp) => [...message.matchAll(re)].map((m) => ({ text: (m[1] ?? m[0]).trim(), at: m.index }));
  const codes = found(/\b[A-Z]{3}\b/g).filter((c) => !NOT_AIRPORTS.has(c.text));
  const aliases = found(/\b[A-Z]{2}\b/g).filter((c) => aliasOf(c.text)); // "LA"
  const names = found(/\b[A-Z][a-z']+(?: [A-Z][a-z']+)*/g).filter((c) => c.text.length >= 4 && !stateCode(c.text));
  const beforeAirport = found(/\b([a-z'.]+)\s+(?:international\s+)?airport\b/g).filter((c) => !SMALL_WORDS.has(c.text)); // "bradley airport"
  return [...codes, ...aliases, ...names, ...beforeAirport].sort((a, b) => a.at - b.at);
}

const hasWord = (text: string | null, word: string) =>
  new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text ?? "");

/**
 * The airports lookup_airport returns for one candidate, when the match is safe: an exact code, an alias or metro area the tool knows,
 * or a name whose first word is a whole word of the airport's name or city. The first word of the question must be the city itself
 * ("Boston ..."), so "Long haul ..." is not Long Beach. Only airports with an FAA hub class count.
 */
async function resolve(c: { text: string; at: number }, run: RunTool): Promise<string[]> {
  const result = (await run("lookup_airport", { query: c.text }, false)) as { matches?: Match[]; assumed?: string } | undefined;
  const matches = (result?.matches ?? []).filter((a) => a.hub);
  if (result?.assumed) return matches.map((a) => a.iata);
  const first = matches[0];
  if (!first) return [];
  if (first.iata === c.text.toUpperCase()) return [first.iata];
  if (/^[A-Z]{3}$/.test(c.text)) return []; // a code is never searched as a name
  const word = c.text.split(" ")[0]!;
  const safe =
    c.at === 0
      ? first.municipality?.toLowerCase() === c.text.toLowerCase()
      : hasWord(first.name, word) || hasWord(first.municipality, word);
  return safe ? [first.iata] : [];
}

/** The region, metro area or state the question names, as score_airports takes it. */
function placeOf(message: string): { region: string } | { state: string } | undefined {
  const words = message
    .toLowerCase()
    .replace(/[^a-z\s-]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  const phrases = [3, 2, 1].flatMap((n) => words.slice(0, words.length - n + 1).map((_, i) => words.slice(i, i + n).join(" "))); // longest first: "west virginia" before "west"
  const metro = phrases.find((p) => metroOf(p) && p !== "dc");
  if (metro) return { region: metro.replace(/^the /, "") };
  for (const p of phrases) {
    if (p.length >= 4 && stateCode(p)) return { state: stateCode(p)! };
    if (Object.hasOwn(REGIONS, p.replaceAll(" ", "-")) && p !== "territories") return { region: p };
  }
  const code = (message.match(/\b[A-Z]{2}\b/g) ?? []).find((c) => stateCode(c) && !aliasOf(c)); // "TX"; "LA" is taken as Los Angeles
  return code ? { state: code } : undefined;
}

/**
 * Answers from code. Returns true when the question named more airports than the reply shows.
 * The routed tool's result is shown when there is one; otherwise the basic facts of the first 3 airports named.
 */
export async function answerFromCode(message: string, run: RunTool): Promise<boolean> {
  const airports: string[] = [];
  for (const c of candidates(message).slice(0, NAMED_TRIED))
    for (const iata of await resolve(c, run)) if (!airports.includes(iata)) airports.push(iata);

  const tool = ROUTES.find(([re]) => re.test(message))?.[1];
  const place = placeOf(message);
  const list = airports.slice(0, 10);
  let input: object | undefined;
  if (tool === "score_airports") input = place ?? (list.length ? { airports: list } : NATIONWIDE.test(message) ? {} : undefined);
  else if (tool === "get_delay_stats" && list.length) input = { airports: list };
  else if (tool && list.length) input = { airport: list[0] }; // route mix and unmet demand take one airport
  if (tool && input && (await run(tool, input, true))) return false;

  for (const iata of airports.slice(0, NAMED_MAX)) await run("lookup_airport", { query: iata }, true);
  return airports.length > NAMED_MAX;
}
