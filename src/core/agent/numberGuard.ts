// The number guard: every number in the final answer must come from this turn's tool results, the user's message or the reference list.
// It does not judge the text, it only looks at the digits.
//
// Known (what lets a number pass):
//  - values in the tool results (not field names, not the model's tool arguments, not prose fields like sources and caveats),
//  - numbers in the user's message,
//  - REFERENCE_NUMBERS (years, scale and definitions) as plain numbers, and bare whole numbers up to SMALL_COUNT.
// A number matches a known one when it equals it rounded the way the answer rounds ("21%" for 20.99, "5.6M" for 5,612,088);
// "43%" also matches a fraction 0.43. Links the tools gave are skipped; any other link is checked digit by digit.
// A runway the tools named ("28R", "10L/28R") is a name in the answer, not a number: see collectRunways. Any other is checked.
//
// Two plain steps: find every digit run, then read what follows it (%, k, M, million, ...; spaces and ** in between are fine).
// Known limits, on purpose: only the value is checked (not the unit or the sign; a number that happens to exist in the tool
// output passes); units like trillion, pp or bps are not read; a range "40-45%" is two numbers; a zero-width space splits a
// number in two; CJK numerals are not read. Digits that NFKC does not fold to 0-9 (Arabic-Indic, Devanagari, ...) are not read:
// the answer is flagged with them as written (fail closed).

import { REFERENCE_NUMBERS } from "../scoring/config.js";

export interface GuardResult {
  ok: boolean;
  unverified: string[]; // the numbers as written in the answer
}

const SMALL_COUNT = 12; // "top 3", "12 months": bare whole numbers up to this are not checked
const REFERENCE = new Set(REFERENCE_NUMBERS);

// A digit run: "5,612,088", "20.99", "2500", ".5". Commas count only as thousands groups.
const DIGITS = /(?<![\w.])\.\d+|\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;

// What multiplies the number when it follows it. Any other glued letters (mins, pax, ft, hrs, mi, x) are a plain number.
const SCALE = new Map([
  ["k", 1e3],
  ["thousand", 1e3],
  ["אלף", 1e3],
  ["m", 1e6],
  ["mn", 1e6],
  ["million", 1e6],
  ["מיליון", 1e6],
  ["b", 1e9],
  ["bn", 1e9],
  ["billion", 1e9],
  ["מיליארד", 1e9],
]);
const scaleOf = (suffix: string): number => SCALE.get(suffix.toLowerCase()) ?? 1;
const PERCENT_WORDS = new Set(["percent", "pct", "אחוז", "\u066A"]);

// What is behind the digits: letters or % glued to them ("5.6M", "21%", "mins"), else after spaces / ** / _ a % or a word ("9 %", "**9**%", "5 million"),
// else a short scale ("8 M", "2 bn", "12 k", "3 MM"; a bare spaced "m" is metres; a spaced "B" is billions unless the word before is gate, concourse, terminal or pier: "Gate 9 B").
const GAP = String.raw`[^\S\n]*[*_]*[^\S\n]*`;
const GLUED = /^(?:[%\u066A]|[A-Za-z]+)/;
const SPACED_WORD = new RegExp(`^${GAP}(?:[%\u066A]|million|billion|thousand|percent|pct|מיליון|מיליארד|אלף|אחוז)`, "i");
const SPACE_B_NAME = /\b(?:gate|concourse|terminal|pier)\s+$/i; // "Gate 9 B": a place, not billions
const SPACED_SHORT = new RegExp(`^${GAP}(?:[kK]|MM?|B|[mM][nN]|[bB][nN])(?![A-Za-z])`);
const CODE_PREFIX = /\b([A-Z]{1,3})-?$/;

// A runway name ("28R", "10L/28R", "4L-22R") is the one thing with digits that is a name: 1-36 with L, C or R glued to it, as a
// whole token, alone or as the two ends of a pair. In an answer it is skipped ONLY when this turn's tool results name that same
// runway (collectRunways); any other is read as a number and checked. Nothing near the word "runway" is skipped for that reason:
// "Runway 28", "Runway 28R is 9,000 feet" and "28R" from the model's memory are all checked.
const RWY = "(?:0?[1-9]|[12]\\d|3[0-6])[LCRlcr]";
const RUNWAY = new RegExp(`(?<![\\p{L}\\p{N}.,$€£₪])${RWY}(?![\\p{L}\\p{N}%]|[.,]\\d)`, "gu"); // each end of "10L/28R" is one match
const runwayKey = (name: string): string => name.toUpperCase().replace(/^0/, ""); // "01l" is "1L"

/** The runways a tool result names, each end of a pair by itself: "28L/28R" gives 28L and 28R. Every field counts, notes and assumptions too. */
export function collectRunways(value: unknown, into = new Set<string>()): Set<string> {
  if (typeof value === "string") for (const m of normalise(value).matchAll(RUNWAY)) into.add(runwayKey(m[0]));
  else if (Array.isArray(value)) value.forEach((v) => collectRunways(v, into));
  else if (value && typeof value === "object") Object.values(value).forEach((v) => collectRunways(v, into));
  return into;
}

/** Where the answer names a runway the tools named: [start, end) of each. */
function runwaySpans(text: string, known: ReadonlySet<string>): [number, number][] {
  if (!known.size) return [];
  return [...text.matchAll(RUNWAY)].filter((m) => known.has(runwayKey(m[0]))).map((m) => [m.index, m.index + m[0].length]);
}

interface Found {
  shown: string; // as written in the answer: "5,612,088", "21 %", "5.6M"
  written: string; // "5,612,088"
  value: number; // 5612088, scaled when a suffix says so
  suffix: string; // "%", "M", "million", "ft", or ""
}

/** Every number in the text, with its suffix. The numbers inside a runway the tools named (`runways`, an answer only) are left out. */
function numbersIn(text: string, runways: [number, number][] = []): Found[] {
  const out: Found[] = [];
  for (const m of text.matchAll(DIGITS)) {
    const written = m[0];
    const after = text.slice(m.index! + written.length);
    const short = SPACED_SHORT.exec(after)?.[0] ?? "";
    const isPlaceB = short.replace(/[\s*_]/g, "") === "B" && SPACE_B_NAME.test(text.slice(0, m.index!));
    const raw = (GLUED.exec(after) ?? SPACED_WORD.exec(after))?.[0] ?? (isPlaceB ? "" : short);
    const word = raw.replace(/^[\s*_]+/, "");
    const suffix = PERCENT_WORDS.has(word.toLowerCase()) ? "%" : word === "MM" ? "M" : word; // MM: finance for million (a lower-case "mm" is millimetres)
    // A code is a short capital prefix before 1-4 plain digits: A320, B6, T-100. A currency/period prefix, a comma or a decimal makes it a number:
    // "USD4,500,000", "USD312.50", "FY2031", "A1,234,567", "LAX-5,612,088" are checked.
    const prefix = CODE_PREFIX.exec(text.slice(0, m.index!))?.[1];
    if (
      prefix &&
      !/^(?:FY|CY|USD|EUR|GBP|ILS|NIS|JPY|CAD|AUD|CHF)$/.test(prefix) &&
      /^\d{1,4}$/.test(written) &&
      suffix !== "%" &&
      scaleOf(suffix) === 1
    )
      continue;
    // A runway the tools named. Only a plain number counts as one.
    const inRunway = runways.some(([from, to]) => m.index! >= from && m.index! + written.length <= to);
    if (inRunway && /^\d{1,2}$/.test(written) && suffix !== "%" && scaleOf(suffix) === 1) continue;
    // "2020s" and "99th": the s or th is not a unit. The number is still checked (and small counts like "3rd" stay unchecked).
    const isEnding = /^(?:s|st|nd|rd|th)$/i.test(suffix);
    const unit = isEnding ? "" : suffix;
    out.push({ shown: written + (isEnding ? "" : raw), written, value: Number(written.replace(/,/g, "")) * scaleOf(unit), suffix: unit });
  }
  return out;
}

// Keys that hold method text or links (assumptions, caveats, sources). A number inside them is not a data value,
// so it must not make a model's number look verified. Notes and context ARE data: "12.5M passenger cap" is a fact the tool returned.
// Flag labels are wording too, never data.
const PROSE_KEYS = new Set(["assumptions", "sources", "caveat", "url", "source", "assumed", "flags", "reported"]);

/** The values of a tool result, one string per value: no field names (del15Pct is not the number 15), no prose fields, and a suffix cannot reach into the next field. */
export function dataOnly(result: unknown): string[] {
  const values: string[] = [];
  const walk = (x: unknown): void => {
    if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === "object") {
      for (const [k, v] of Object.entries(x)) if (!PROSE_KEYS.has(k)) walk(v);
    } else if (x !== null && x !== undefined) values.push(String(x));
  };
  walk(result);
  return values;
}

/**
 * Fullwidth and mathematical digits fold to 0-9 (NFKC). Other numeric signs (superscripts, subscripts, fractions, circled numbers)
 * get a space in front first, so "21¹" reads as 21 and 1, not 211. Applied to the answer, the tool data, the user's message and links alike.
 * Digits NFKC leaves alone (Arabic-Indic, Devanagari) stay as they are: see NON_ASCII_DIGITS.
 */
const normalise = (text: string): string => text.replace(/\p{No}+/gu, " $&").normalize("NFKC");
const NON_ASCII_DIGITS = /(?![0-9])\p{Nd}[\p{Nd}.,٫٬]*[%٪]?/gu;

// A link: http(s)://... or a bare www. host, up to whitespace or a closing ) ] > " '. Sentence punctuation and markdown marks (* _ ` ~) at the end are not part of it.
const URL = /(?:https?:\/\/|www\.)[^\s)\]>"']+/gi;
const bare = (link: string): string => link.replace(/[.,;:!?*_`~]+$/, "");

/** Every link in a tool result or a message, prose fields (sources, url) included: these are the links an answer may quote. */
export function collectUrls(value: unknown, into = new Set<string>()): Set<string> {
  if (typeof value === "string") for (const link of normalise(value).match(URL) ?? []) into.add(bare(link));
  else if (Array.isArray(value)) value.forEach((v) => collectUrls(v, into));
  else if (value && typeof value === "object") Object.values(value).forEach((v) => collectUrls(v, into));
  return into;
}

/** All numbers in the given texts (tool values, the user's question), as positive values. "12.5M" in a note counts as 12.5 and as 12,500,000. */
export function collectNumbers(texts: string[]): Set<number> {
  const found = new Set<number>();
  for (const t of texts)
    for (const n of numbersIn(normalise(t).replace(URL, " "))) {
      // digits inside a link (a date in a path, "100-years") are not data
      found.add(Number(n.written.replace(/,/g, "")));
      found.add(n.value);
    }
  return found;
}

/**
 * knownUrls: links this turn's tool results (or the user) gave, exactly as written. Only those are skipped; any other link is checked digit by digit.
 * knownRunways: the runways this turn's tool results named (collectRunways). Only those are names; any other "28R" is a number.
 */
export function checkAnswer(
  answer: string,
  known: Set<number>,
  knownUrls: ReadonlySet<string> = new Set(),
  knownRunways: ReadonlySet<string> = new Set(),
): GuardResult {
  const text = normalise(answer)
    .replace(/^[^\S\n]*(?:[1-9]|[12]\d|30)[.)]\s(?=\**\p{L})/gmu, " ") // list numbering: "1. SFO", "13. **WST**"
    .replace(URL, (link) => (knownUrls.has(bare(link)) ? " " : link)); // a quoted source link is not a claim; an invented one stays, so "https://x.com/43%" is still checked
  const unverified: string[] = [];
  for (const n of numbersIn(text, runwaySpans(text, knownRunways))) {
    const isSmall = /^\d+$/.test(n.written) && !n.suffix && Number(n.written) <= SMALL_COUNT;
    const isReference = n.suffix !== "%" && REFERENCE.has(n.value);
    if (!isSmall && !isReference && !isDerivable(n, known)) unverified.push(n.shown.trim());
  }
  unverified.push(...(text.match(NON_ASCII_DIGITS) ?? []));
  return { ok: unverified.length === 0, unverified };
}

/**
 * The allowed error: half a unit of the last digit written. "21.0" allows +/-0.05.
 * A rounded whole number keeps at least two significant digits: 500,000 allows +/-5,000; 5,600,000 allows +/-50,000.
 */
function tolerance(n: Found): number {
  const scale = scaleOf(n.suffix);
  const [whole, decimals] = n.written.replace(/,/g, "").split(".");
  if (decimals !== undefined) return 0.5 * 10 ** -decimals.length * scale + 1e-9;
  const zeros = /0*$/.exec(whole!)![0].length;
  const roundedTo = whole!.length >= 4 && zeros >= 2 ? Math.min(zeros, whole!.length - 2) : 0; // "2020" and "100" are not "about"; "36,000" and "5,600,000" are
  return 0.5 * 10 ** roundedTo * scale + 1e-9;
}

function isDerivable(n: Found, known: Set<number>): boolean {
  const allowed = tolerance(n);
  for (const x of known) {
    if (Math.abs(x - n.value) <= allowed) return true;
    // the tool gave a fraction (0.97 is also read as 97%). Not an exact 1: "confidence: 1" or "Runway 1" must not make "100%" pass; a real 100% is in the data as 100.
    if (n.suffix === "%" && x < 1.5 && x !== 1 && Math.abs(x * 100 - n.value) <= allowed) return true;
  }
  return false;
}
