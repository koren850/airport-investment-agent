// The number guard: every number in the final answer must come from this turn's tool results, the user's message or the reference list.
// It does not judge the text, it only looks at the digits.
//
// Known (what lets a number pass):
//  - values in the tool results (not field names, not the model's tool arguments, not prose fields like sources and caveats),
//  - numbers in the user's message,
//  - REFERENCE_NUMBERS (years, scale and definitions) as plain numbers, and bare whole numbers up to SMALL_COUNT.
// A number matches a known one when it equals it rounded the way the answer rounds ("21%" for 20.99, "5.6M" for 5,612,088);
// "43%" also matches a fraction 0.43. Links the tools gave are skipped; any other link is checked digit by digit.
// A runway name in the answer ("10L/28R", "Runway 4", "28R" in a sentence about a runway) is a name, not a number: see runwaySpans.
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

// A runway name in an answer is a name, not a number. Three shapes, the letters always capitals:
//  - a pair where at least one end has its letter and the ends are 18 apart, as the two ends of a runway are: "10L/28R", "4L-22R".
//    Always a name. "20-28R" is not one.
//  - one designator, 1-36 with L, C or R glued to it and nothing else around it: "28R". A name only when the same sentence says
//    runway / RWY / מסלול: "grew 28R last year", "30L of fuel" and "about 28C" are numbers.
//  - the word and then a number or a pair: "Runway 28", "Runways 10/28", "במסלול 28".
// The last two are names only when no quantity follows: "Runway 28 flights per hour", "runway 30 minutes", "per runway 35 departures"
// and "מסלול 28 טיסות" are numbers. A bare "28" is never a name, and neither is anything with a %, a decimal, a thousands group or a
// scale word behind it ("Runway 28%", "Runway 28 million").
const RWY = "(?:0?[1-9]|[12]\\d|3[0-6])";
const RWY_START = "(?<![\\p{L}\\p{N}.,/$€£₪-])"; // a whole token: not the tail of a word, a number, an amount or a range
const RWY_END = "(?![\\p{L}\\p{N}%]|[.,]\\d)";
const RUNWAY_WORD = "(?:[Rr]unways?|RUNWAYS?|RWY|[Rr]wy|[ובלמהשכ]{0,2}מסלול(?:ים|י)?)"; // Hebrew with its prefixes: במסלול, למסלול, ממסלול
const RUNWAY_PAIR = new RegExp(`${RWY_START}(?:${RWY}[LCR][/-]${RWY}[LCR]?|${RWY}[/-]${RWY}[LCR])${RWY_END}`, "gu");
const RUNWAY_ONE = new RegExp(`${RWY_START}${RWY}[LCR]${RWY_END}`, "gu");
const RUNWAY_NAMED = new RegExp(`(?<![\\p{L}\\p{N}])${RUNWAY_WORD}[^\\S\\n]+${RWY}[LCR]?(?:[/-]${RWY}[LCR]?)?${RWY_END}`, "gu");
const SAYS_RUNWAY = new RegExp(`(?<![\\p{L}\\p{N}])${RUNWAY_WORD}(?![\\p{L}\\p{N}])`, "u");
const DESIGNATOR = new RegExp(`^${RWY}[LCR]$`);
// Words that make the number before them a quantity. "of" too: "30L of fuel".
const QUANTITY_WORDS = new Set(
  (
    "of flight flights departure departures arrival arrivals takeoffs landings operations movements aircraft planes jets passengers pax " +
    "boardings enplanements seats people gates slots delays cancellations minute minutes min mins hour hours hr hrs second seconds sec secs " +
    "day days week weeks month months year years time times foot feet ft meter meters metre metres m km mile miles mi nm knots kt kts " +
    "percent pct percentage point points pp dollars usd million billion thousand k per each litres liters gallons tons tonnes degrees " +
    "טיסות טיסה המראות נחיתות תנועות מטוסים נוסעים עולים מושבים שערים עיכובים ביטולים דקות דקה שעות שעה שניות ימים שבועות חודשים שנים " +
    "פעמים רגל מטר מטרים מייל מיילים אחוז אחוזים נקודות נקודת דולר מיליון מיליארד אלף ליטר טון מעלות"
  ).split(" "),
);
/** Is the number that ends at `to` counted in something? True when one of the next two words is a number, a %, or a unit ("28 flights per hour"). Another runway ("and 28R") is not. */
function quantityFollows(text: string, to: number): boolean {
  const next =
    text
      .slice(to, to + 60)
      .split("\n")[0]!
      .match(/[\p{L}\p{N}%٪]+/gu) ?? [];
  return next.slice(0, 2).some((w) => !DESIGNATOR.test(w) && (/[\p{N}%٪]/u.test(w) || QUANTITY_WORDS.has(w.toLowerCase())));
}
/** The sentence around [from, to): up to a line break or a . ! ? that ends a sentence (a decimal point does not). */
function sentenceAround(text: string, from: number, to: number): string {
  const ends = [...text.matchAll(/[.!?](?=\s|$)|\n/g)].map((m) => m.index);
  const start = ends.findLast((e) => e < from) ?? -1;
  return text.slice(start + 1, ends.find((e) => e >= to) ?? text.length);
}
/** Where the runway names of an answer are: [start, end) of each. */
function runwaySpans(text: string): [number, number][] {
  const span = (m: RegExpExecArray): [number, number] => [m.index, m.index + m[0].length];
  // the two ends of one runway are 18 apart (10 and 28): "20-28R" is a range, not a pair
  const pairs = [...text.matchAll(RUNWAY_PAIR)].filter((m) => Math.abs(parseInt(m[0]) - parseInt(m[0].split(/[/-]/)[1]!)) === 18).map(span);
  const ones = [...text.matchAll(RUNWAY_ONE)]
    .map(span)
    .filter(([from, to]) => SAYS_RUNWAY.test(sentenceAround(text, from, to)) && !quantityFollows(text, to));
  const named = [...text.matchAll(RUNWAY_NAMED)]
    .map(span)
    .filter(([from, to]) => !quantityFollows(text, to) && !/(?<![\p{L}\p{N}])(?:per|a|each|every|לכל)\s+$/iu.test(text.slice(0, from))); // "per runway 35": a rate
  return [...pairs, ...ones, ...named];
}

interface Found {
  shown: string; // as written in the answer: "5,612,088", "21 %", "5.6M"
  written: string; // "5,612,088"
  value: number; // 5612088, scaled when a suffix says so
  suffix: string; // "%", "M", "million", "ft", or ""
}

/** Every number in the text, with its suffix. With `skipRunways` (an answer), the numbers inside a runway name are left out. */
function numbersIn(text: string, skipRunways = false): Found[] {
  const out: Found[] = [];
  const runways = skipRunways ? runwaySpans(text) : [];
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
    // A runway name. Only a plain number counts as one: "Runway 28 %" and "Runway 28 million" are checked.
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

/** knownUrls: links this turn's tool results (or the user) gave, exactly as written. Only those are skipped; any other link is checked digit by digit. */
export function checkAnswer(answer: string, known: Set<number>, knownUrls: ReadonlySet<string> = new Set()): GuardResult {
  const text = normalise(answer)
    .replace(/^[^\S\n]*(?:[1-9]|[12]\d|30)[.)]\s(?=\**\p{L})/gmu, " ") // list numbering: "1. SFO", "13. **WST**"
    .replace(URL, (link) => (knownUrls.has(bare(link)) ? " " : link)); // a quoted source link is not a claim; an invented one stays, so "https://x.com/43%" is still checked
  const unverified: string[] = [];
  for (const n of numbersIn(text, true)) {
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
