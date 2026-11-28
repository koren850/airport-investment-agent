// The number guard: every number in the final answer must come from this turn's tool results, the user's message or the reference list.
// It does not judge the text, it only looks at the digits. A number passes when a known number, rounded the way
// the answer rounds it, gives the same value. Known = tool data values (not the model's tool arguments), the user's message, REFERENCE_NUMBERS.
//
// Two plain steps: find every digit run, then read what is glued behind it (the suffix).
// Known limits, on purpose: only the value is checked (not the unit or the sign; a number that happens to exist in the
// tool output passes), and bare whole numbers up to SMALL_COUNT are not checked at all.

import { REFERENCE_NUMBERS } from "../scoring/config.js";

export interface GuardResult {
  ok: boolean;
  unverified: string[]; // the numbers as written in the answer
}

const SMALL_COUNT = 12; // "top 3", "12 months": bare whole numbers up to this are not checked

// A digit run: "5,612,088", "20.99", "2500". Commas count only as thousands groups.
const DIGITS = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;

// What multiplies the number when it follows it. Any other glued letters (mins, pax, ft, hrs, mi, x) are a plain number.
const SCALE: Record<string, number> = { k: 1e3, thousand: 1e3, אלף: 1e3, m: 1e6, mn: 1e6, million: 1e6, מיליון: 1e6, b: 1e9, bn: 1e9, billion: 1e9, מיליארד: 1e9 };
const scaleOf = (suffix: string): number => { const k = suffix.toLowerCase(); return Object.hasOwn(SCALE, k) ? SCALE[k]! : 1; }; // own keys only: "constructor" is not a scale
const PERCENT_WORDS = new Set(["percent", "pct", "אחוז"]);

// Accepted as plain numbers only (with a % they must come from a tool): the years, scale and definitions the tools talk about.
// Years are otherwise ordinary numbers: "2021" must come from a tool.
const REFERENCE = new Set(REFERENCE_NUMBERS);

interface Found {
  written: string; // "5,612,088"
  value: number; // 5612088, scaled when a suffix says so
  suffix: string; // "%", "M", "million", "ft", or ""
  start: number;
  end: number; // end of the digits plus the suffix
}

/** What is glued behind the digits: raw is the text it covers, suffix is the same without spaces ("percent" counts as "%"). */
function readSuffix(after: string): { raw: string; suffix: string } {
  const percentSign = /^%/.exec(after);
  const gluedLetters = /^[A-Za-z]+/.exec(after); // k, M, bn, mins, ft, pct
  const spacedWord = /^ ?(?:million|billion|thousand|percent|pct|מיליון|מיליארד|אלף|אחוז)/i.exec(after);
  const raw = (percentSign ?? gluedLetters ?? spacedWord)?.[0] ?? "";
  const word = raw.trim();
  return { raw, suffix: PERCENT_WORDS.has(word.toLowerCase()) ? "%" : word };
}

/** Every number in the text, with its suffix. */
function numbersIn(text: string): Found[] {
  const out: Found[] = [];
  for (const m of text.matchAll(DIGITS)) {
    const start = m.index!;
    const written = m[0];
    const { raw, suffix } = readSuffix(text.slice(start + written.length));
    const scale = scaleOf(suffix);
    // A code is a short capital prefix with nothing that makes it a quantity: A320, B6, T-100 ("USD45m", "near-90%" are numbers).
    const isCode = /\b[A-Z]{1,3}-?$/.test(text.slice(0, start)) && suffix !== "%" && scale === 1;
    if (isCode) continue;
    // "2020s" and "99th": the s or th is not a unit. The number is still checked (and small counts like "3rd" stay unchecked).
    const isEnding = /^(?:s|st|nd|rd|th)$/i.test(suffix);
    const length = written.length + (isEnding ? 0 : raw.length);
    out.push({ written, value: Number(written.replace(/,/g, "")) * scale, suffix: isEnding ? "" : suffix, start, end: start + length });
  }
  return out;
}

// Keys that hold method text or links (assumptions, caveats, sources). A number inside them is not a data value,
// so it must not make a model's number look verified. Notes and context ARE data: "12.5M passenger cap" is a fact the tool returned.
const PROSE_KEYS = new Set(["assumptions", "sources", "caveat", "url", "source", "assumed"]);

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
 * Digits in any script become 0-9 before anything is read: fullwidth "４３" (NFKC), Arabic-Indic "٤٣", Devanagari; Arabic % and separators too.
 * Unicode decimal digits come in runs of ten in order, so the value is the distance from the start of the run, modulo 10.
 * Other numeric signs (superscripts, subscripts, fractions, circled numbers) get a space in front first, so "21¹" reads as 21 and 1, not 211.
 * Applied to the answer, the tool data, the user's message and links alike, so both sides of the comparison are written the same way.
 * Known limits: a zero-width space inside a number splits it into two numbers, and CJK numerals (二十一) are not digits and are not read.
 */
function asciiDigits(text: string): string {
  const isDigit = (cp: number) => /\p{Nd}/u.test(String.fromCodePoint(cp));
  return text.replace(/\p{No}+/gu, " $&").normalize("NFKC").replace(/[\u066A\u066B\u066C]/g, (c) => ({ "\u066A": "%", "\u066B": ".", "\u066C": "," })[c]!).replace(/\p{Nd}/gu, (d) => {
    const cp = d.codePointAt(0)!;
    if (cp < 128) return d;
    let zero = cp;
    while (isDigit(zero - 1)) zero--;
    return String((cp - zero) % 10);
  });
}

// A link: http(s)://... or a bare www. host, up to whitespace or a closing ) ] > " '. Sentence punctuation and markdown marks (* _ ` ~) at the end are not part of it.
const URL = /(?:https?:\/\/|www\.)[^\s)\]>"']+/gi;
const linksIn = (text: string): { url: string; start: number }[] =>
  [...text.matchAll(URL)].map((m) => ({ url: m[0].replace(/[.,;:!?*_`~]+$/, ""), start: m.index! }));

/** Every link in a tool result or a message, prose fields (sources, url) included: these are the links an answer may quote. */
export function collectUrls(value: unknown, into = new Set<string>()): Set<string> {
  if (typeof value === "string") for (const l of linksIn(asciiDigits(value))) into.add(l.url);
  else if (Array.isArray(value)) value.forEach((v) => collectUrls(v, into));
  else if (value && typeof value === "object") Object.values(value).forEach((v) => collectUrls(v, into));
  return into;
}

/** All numbers in the given texts (tool values, the user's question), as positive values. "12.5M" in a note counts as 12.5 and as 12,500,000. */
export function collectNumbers(texts: string[]): Set<number> {
  const found = new Set<number>();
  for (const t of texts)
    for (const n of numbersIn(asciiDigits(t).replace(URL, " "))) { // digits inside a link (a date in a path, "100-years") are not data
      found.add(Number(n.written.replace(/,/g, "")));
      found.add(n.value);
    }
  return found;
}

/** knownUrls: links this turn's tool results (or the user) gave, exactly as written. Only those are skipped; any other link is checked digit by digit. */
export function checkAnswer(answer: string, known: Set<number>, knownUrls: ReadonlySet<string> = new Set()): GuardResult {
  let text = asciiDigits(answer).replace(/^[^\S\n]*(?:[1-9]|[12]\d|30)[.)]\s(?=\**\p{L})/gmu, " "); // list numbering: "1. SFO", "13. **WST**"
  // a quoted source link is not a claim: blank it (same length, so positions hold). An invented link stays, so "https://x.com/43%" is still checked.
  for (const l of linksIn(text)) if (knownUrls.has(l.url)) text = text.slice(0, l.start) + " ".repeat(l.url.length) + text.slice(l.start + l.url.length);
  const unverified: string[] = [];
  for (const n of numbersIn(text)) {
    const isSmall = /^\d+$/.test(n.written) && !n.suffix && Number(n.written) <= SMALL_COUNT;
    const isReference = n.suffix !== "%" && REFERENCE.has(n.value);
    if (isSmall || isReference) continue;
    if (!isDerivable(n, known)) unverified.push(text.slice(n.start, n.end).trim());
  }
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
