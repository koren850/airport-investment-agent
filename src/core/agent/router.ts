// Data mode's router: the code's own answer when no model answered. Called only by ask().

import { REGIONS, stateCode } from "../data/regions.js";
import { aliasOf, metroOf } from "../tools/lookupAirport.js";

// When no model answered, the code still answers what it can. Keywords pick one deterministic tool, lookup_airport resolves the airports
// the question names (codes, names and cities), and data mode prints the result as plain lines. No explanation: that needs a model.

/** Runs a tool; `keep` puts the result into the reply. Undefined when the tool refused, failed or ran out of time. */
type RunTool = (name: string, input: unknown, keep: boolean) => Promise<Record<string, unknown> | undefined>;

// First match wins: "long haul delays" is a route question. Each of these words names its tool; all need an airport the code could resolve.
const ROUTES: [RegExp, string][] = [
  [/long[- ]?haul|טווח ארוך|ארוכות/i, "get_route_mix"],
  [/unmet|ביקוש/i, "get_unmet_demand_proxies"],
  [/delay|congest|on[- ]time|עיכוב|עומס/i, "get_delay_stats"],
  [/rank|candidate|invest|expan|דירוג|דרג|מועמד/i, "score_airports"],
];
// Words too general to pick a tool for an airport ("best", "top", "state"): they only ask for the ranking when the question names a region or state.
const RANKING_OF_A_PLACE = /rank|candidate|invest|expan|best|\btop\b|region|\bstate\b|דירוג|דרג|מועמד|אזור|מדינה/i;
// "Southern California" is not California: a state or region with one of these words before it is not guessed.
const PART_OF = new Set([
  "southern",
  "northern",
  "eastern",
  "western",
  "central",
  "upstate",
  "downstate",
  "greater",
  "south",
  "north",
  "east",
  "west",
]);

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
// Ordinary words that open or fill a question ("Tell me about ...", "What is ...", "the busiest airport"): never looked up as an airport name.
// English only: names are found by a Latin capital letter, so a Hebrew word never gets here.
const COMMON_WORDS = new Set(
  (
    "tell show give list find name rank compare explain describe check print say help please thanks hello what which who whom whose where " +
    "when why how is are was were will would should could can may might must does did do has have had there here this that these those " +
    "it its they them their we our you your my me i a an the and or but if then than so not no yes all any some each every both many much " +
    "more most less least few other another same such only also just very about for from with without into onto over under between among " +
    "near at in on of to by as per up down out off after before during since until now today currently last next first second " +
    "bigger biggest larger largest smaller smallest best better worst worse good bad busy busier busiest top " +
    "higher highest lower lowest late early delay delays delayed congestion congested flight flights airline airlines " +
    "airport airports runway runways passenger passengers boardings data growth demand invest investment expansion expand hub hubs score " +
    "scores ranking candidates average total number rate share percent year years month months let lets make get got see look know think " +
    "want need like use using given based according versus"
  ).split(" "),
);
// Ordinary alone, but the start of a place name before another capital: "Long haul" and "the main airport" against "Long Beach" and "New Orleans".
const ALONE_WORDS = new Set("new old big large small high low long short major main grand great little north south east west".split(" "));
/** Is word i of a capitalised run an ordinary word, not part of a name? */
const isCommon = (words: string[], i = 0) => {
  const w = words[i]!.toLowerCase();
  return COMMON_WORDS.has(w) || (ALONE_WORDS.has(w) && i === words.length - 1);
};
const NAMED_MAX = 3; // airports whose basic facts are shown
const NAMED_TRIED = 10; // name lookups at most

/** The fields of a lookup_airport match that resolve() reads. */
interface Match {
  iata: string;
  name: string;
  municipality: string | null;
  hub: string | null;
}

/**
 * What may be an airport, in the order the question says it: codes, capitalised names ("Bradley", "Santa Ana") and the word before "airport".
 * An ordinary word (COMMON_WORDS) is never one, so "Tell me about XQZ" looks up XQZ and nothing else.
 * Each candidate is a list of texts to try: a capitalised run is tried whole and then without its first words ("Compare Boston" -> "Boston").
 */
function candidates(message: string): { tries: string[]; at: number }[] {
  const found = (re: RegExp) => [...message.matchAll(re)].map((m) => ({ text: (m[1] ?? m[0]).trim(), at: m.index }));
  const one = (c: { text: string; at: number }) => ({ tries: [c.text], at: c.at });
  const codes = found(/\b[A-Z]{3}\b/g).filter((c) => !NOT_AIRPORTS.has(c.text));
  const aliases = found(/\b[A-Z]{2}\b/g).filter((c) => aliasOf(c.text)); // "LA"
  const names = found(/\b[A-Z][a-z']+(?: [A-Z][a-z']+)*/g).flatMap((c) => {
    const all = c.text.split(" ");
    const skip = all.findIndex((_, i) => !isCommon(all, i)); // "Tell", "What Is": ordinary words in front are not part of a name
    if (skip < 0) return [];
    const words = all.slice(skip);
    const tries = words.map((_, i) => words.slice(i).join(" ")).filter((t) => t.length >= 4 && !stateCode(t) && !isCommon(t.split(" ")));
    return [{ tries, at: c.at + all.slice(0, skip).join(" ").length + (skip ? 1 : 0) }];
  });
  const beforeAirport = found(/\b([a-z'.]+)\s+(?:international\s+)?airport\b/g).filter(
    (c) => !SMALL_WORDS.has(c.text) && !isCommon([c.text]),
  ); // "bradley airport", not "busiest airport"
  return [...codes.map(one), ...aliases.map(one), ...names, ...beforeAirport.map(one)].sort((a, b) => a.at - b.at);
}

/** Is `word` in the text as a whole word, in any case? A null text has no words. */
const hasWord = (text: string | null, word: string) =>
  new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`, "i").test(text ?? "");

/**
 * The airports lookup_airport returns for one text, when the match is safe: an exact code, an alias or metro area the tool knows,
 * the airport's city ("Boston", "Portland Maine"), or a word of the airport's name ("Bradley"). A word that starts the question
 * must be the city itself, so "Long haul ..." is not Long Beach. Only airports with an FAA hub class count.
 */
async function resolve(text: string, startsQuestion: boolean, run: RunTool): Promise<string[]> {
  const result = (await run("lookup_airport", { query: text }, false)) as { matches?: Match[]; assumed?: string } | undefined;
  const matches = (result?.matches ?? []).filter((a) => a.hub);
  if (result?.assumed) return matches.map((a) => a.iata);
  const first = matches[0];
  if (!first) return [];
  if (first.iata === text.toUpperCase()) return [first.iata];
  if (/^[A-Z]{3}$/.test(text)) return []; // a code is never searched as a name
  const city = first.municipality?.toLowerCase() ?? "";
  const isCity = city !== "" && (text.toLowerCase() === city || text.toLowerCase().startsWith(`${city} `)); // the rest is the state: lookup_airport checked it
  return isCity || (!startsQuestion && hasWord(first.name, text.split(" ")[0]!)) ? [first.iata] : [];
}

/** The region, metro area or state the question names in words, as score_airports takes it. Never a part of one ("Southern California"). */
function placeOf(message: string): { region: string } | { state: string } | undefined {
  const words = message
    .toLowerCase()
    .replace(/[^a-z\s-]/g, " ")
    .split(/\s+/)
    .filter(Boolean);
  // longest first: "west virginia" before "west"
  for (const n of [3, 2, 1])
    for (let i = 0; i + n <= words.length; i++) {
      const p = words.slice(i, i + n).join(" ");
      const place = metroOf(p) && p !== "dc" ? { region: p.replace(/^the /, "") } : placeNamed(p);
      if (place) return PART_OF.has(words[i - 1] ?? "") ? undefined : place;
    }
  return undefined;
}
/**
 * A state by its full name ("texas") or a region by its name ("new england"), in the shape score_airports takes.
 * Never a 2-letter state code (see answerFromCode for those), and never "territories".
 */
const placeNamed = (p: string): { region: string } | { state: string } | undefined =>
  p.length >= 4 && stateCode(p)
    ? { state: stateCode(p)! }
    : Object.hasOwn(REGIONS, p.replaceAll(" ", "-")) && p !== "territories"
      ? { region: p }
      : undefined;

/**
 * Answers from code. Returns true when the question named more airports than the reply shows.
 * Conservative on purpose, it is the last resort: a tool runs only for airports or a place the code resolved, never for the whole nation,
 * and a place it does not know is not guessed. The routed tool's result is shown when there is one; otherwise the basic facts of the
 * first 3 airports named; otherwise nothing, and the reply says what the agent covers.
 */
export async function answerFromCode(message: string, run: RunTool): Promise<boolean> {
  const airports: string[] = [];
  let lookups = 0;
  for (const c of candidates(message))
    for (const [i, text] of c.tries.entries()) {
      if (++lookups > NAMED_TRIED) break;
      const found = await resolve(text, c.at === 0 && i === 0, run);
      for (const iata of found) if (!airports.includes(iata)) airports.push(iata);
      if (found.length) break; // "Santa Ana" resolved: "Ana" is not tried
    }

  const list = airports.slice(0, 10);
  // A place named in words comes first; then the airports; a 2-letter state code ("TX") only when no airport was named ("SFO OR OAK" is two airports).
  const stateByCode = (message.match(/\b[A-Z]{2}\b/g) ?? []).find((c) => stateCode(c) && !aliasOf(c));
  const place = placeOf(message) ?? (!list.length && stateByCode ? { state: stateByCode } : undefined);
  const tool = ROUTES.find(([re]) => re.test(message))?.[1];
  let call: [string, object] | undefined;
  if (place && RANKING_OF_A_PLACE.test(message) && (!tool || tool === "score_airports")) call = ["score_airports", place];
  else if (tool === "score_airports" && list.length) call = [tool, { airports: list }];
  else if (tool === "get_delay_stats" && list.length) call = [tool, { airports: list }];
  else if (tool && tool !== "score_airports" && list.length) call = [tool, { airport: list[0] }]; // route mix and unmet demand take one airport
  if (call && (await run(...call, true))) return false;

  for (const iata of airports.slice(0, NAMED_MAX)) await run("lookup_airport", { query: iata }, true);
  return airports.length > NAMED_MAX;
}
