// The number guard: every number in the final answer must come from this turn's tool results.
// It does not judge the text, it only looks at the digits. A number passes when a tool number,
// rounded the way the answer rounds it, gives the same value.
//
// Two plain steps: find every digit run, then read what is glued behind it (the suffix).

export interface GuardResult {
  ok: boolean;
  unverified: string[]; // the numbers as written in the answer
}

const SMALL_COUNT = 12; // "top 3", "12 months": bare whole numbers up to this are not checked

// A digit run: "5,612,088", "20.99", "2500". Commas count only as thousands groups.
const DIGITS = /\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?/g;

// What multiplies the number when it follows it. Any other glued letters (mins, pax, ft, hrs, mi, x) are a plain number.
const SCALE: Record<string, number> = { k: 1e3, thousand: 1e3, אלף: 1e3, m: 1e6, mn: 1e6, million: 1e6, מיליון: 1e6, b: 1e9, bn: 1e9, billion: 1e9, מיליארד: 1e9 };

// Phrases from the tool descriptions that are definitions, not data. They are cut out before matching, like list numbering.
const DEFINITIONS = [/\b15\+? ?min(?:ute)?s?\b/gi, /\bout of 100\b/gi, /\b0[-–]100\b/g];

// Years: a whole number 1990-2040 is skipped only with a year word right before or after it. Anything else
// ("LAX handled 2050 flights", "2030 flights") must come from a tool. A year that is in the tool data or args passes anyway.
const MONTHS = "Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Oct|Nov|Dec";
const YEAR_BEFORE = new RegExp(`(?:\\b(?:in|since|by|from|until|through|to|during|before|after|vs|versus|than|CY|FY|${MONTHS})[a-z]*\\.?|[-–—]|ב-?|מאז|עד)\\s*$`, "i");
const YEAR_AFTER = /^\s*(?:levels?\b|[-–—])/i;

interface Found {
  written: string; // "5,612,088"
  value: number; // 5612088, scaled when a suffix says so
  suffix: string; // "%", "M", "million", "ft", or ""
  start: number;
  end: number; // end of the digits plus the suffix
}

/** Every number in the text, with its suffix. Codes such as A320 and T-100 (a letter, or a letter and a hyphen, right before) are not numbers. */
function numbersIn(text: string): Found[] {
  const out: Found[] = [];
  for (const m of text.matchAll(DIGITS)) {
    const start = m.index!;
    if (/[A-Za-z]-?$/.test(text.slice(0, start))) continue; // A320, T-100
    const written = m[0];
    const after = text.slice(start + written.length);
    // Right behind the digits: %, glued letters (k, M, bn, mins, ft), a scale word, or a spaced K/M/B.
    const raw = (/^%|^[A-Za-z]+|^ ?(?:million|billion|thousand|מיליון|מיליארד|אלף)/i.exec(after) ?? /^ [KMB]\b/.exec(after))?.[0] ?? "";
    const suffix = raw.trim();
    if (/^(?:st|nd|rd|th)$/i.test(suffix)) continue; // 20th
    const scale = SCALE[suffix.toLowerCase()] ?? 1;
    out.push({ written, value: Number(written.replace(/,/g, "")) * scale, suffix, start, end: start + written.length + raw.length });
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

/** All numbers in the given texts (tool values, the user's question), as positive values. "12.5M" in a note counts as 12.5 and as 12,500,000. */
export function collectNumbers(texts: string[]): Set<number> {
  const found = new Set<number>();
  for (const t of texts)
    for (const n of numbersIn(t)) {
      found.add(Number(n.written.replace(/,/g, "")));
      found.add(n.value);
    }
  return found;
}

export function checkAnswer(answer: string, known: Set<number>): GuardResult {
  let text = answer.replace(/^\s*\d{1,2}[.)]\s/gm, " "); // list numbering: "1. SFO"
  for (const phrase of DEFINITIONS) text = text.replace(phrase, " ");
  const unverified: string[] = [];
  for (const n of numbersIn(text)) {
    const whole = /^\d+$/.test(n.written) && !n.suffix;
    const isSmall = whole && Number(n.written) <= SMALL_COUNT;
    const isYear = whole && Number(n.written) >= 1990 && Number(n.written) <= 2040
      && (YEAR_BEFORE.test(text.slice(Math.max(0, n.start - 12), n.start)) || YEAR_AFTER.test(text.slice(n.end, n.end + 10)));
    if (isSmall || isYear) continue;
    if (!isDerivable(n, known)) unverified.push(text.slice(n.start, n.end).trim());
  }
  return { ok: unverified.length === 0, unverified };
}

// "21.0%" matches 20.99 because the answer wrote one decimal: the allowed error is half a unit of the last digit written.
function isDerivable(n: Found, known: Set<number>): boolean {
  const scale = SCALE[n.suffix.toLowerCase()] ?? 1;
  const digits = n.written.split(".")[1]?.length ?? 0;
  const tolerance = 0.5 * 10 ** -digits * scale + 1e-9;
  for (const x of known) {
    if (Math.abs(x - n.value) <= tolerance) return true;
    if (n.suffix === "%" && Math.abs(x * 100 - n.value) <= tolerance) return true; // the tool gave a fraction
  }
  return false;
}
