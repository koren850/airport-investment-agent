// The number guard: every number in the final answer must come from this turn's tool results.
// It does not judge the text, it only looks at the digits. A number passes when a tool number,
// rounded the way the answer rounds it, gives the same value.

export interface GuardResult {
  ok: boolean;
  unverified: string[]; // the numbers as written in the answer
}

const SMALL_COUNT = 12; // "top 3", "12 months": bare whole numbers up to this are not checked

// A number, an optional unit, and nothing letter-like glued to the front (that is a code such as B6, A320, T-100).
// Units: % ; k m b bn x min glued to the digits ("30k", "$12m", "1.5x", "45min", any case); K M B after a space; words.
const UNIT = "%|(?:[kKmM]|bn|BN|Bn|[bB]|[xX]|min)\\b|\\s[KMB]\\b|\\s?(?:million|billion|thousand|מיליון|מיליארד|אלף)";
const NUMBER = new RegExp(`(?<![A-Za-z\\d.,]|[A-Za-z]-)(\\d[\\d,]*(?:\\.\\d+)?)(${UNIT})?(?![A-Za-z\\d])`, "gu");
const SCALE: Record<string, number> = { k: 1e3, thousand: 1e3, אלף: 1e3, m: 1e6, million: 1e6, מיליון: 1e6, b: 1e9, bn: 1e9, billion: 1e9, מיליארד: 1e9 }; // x and min are plain

// Years: a whole number 1990-2040 is read as a year and skipped ("2019 levels", "in 2025", "ב-2025").
// Known tolerance: "2030 flights" would pass. Anything outside the range ("2050 flights") must come from a tool.

// Scale words in the tool descriptions, not data: "15 minutes late", "a score out of 100". Only without a unit,
// so "15% cancelled" and "100% late" are still checked.
const DEFINITION_NUMBERS = new Set([15, 100]);

const stripCommas = (s: string) => s.replace(/(\d),(?=\d{3}(?!\d))/g, "$1");

// Keys that hold method text or links (assumptions, caveats, sources). A number inside them is not a data value,
// so it must not make a model's number look verified. Notes and context ARE data: "12.5M passenger cap" is a fact the tool returned.
const PROSE_KEYS = new Set(["assumptions", "sources", "caveat", "url", "source", "assumed"]);

/** The values of a tool result as text: no field names (del15Pct is not the number 15) and no prose fields. */
export function dataOnly(result: unknown): string {
  const values: string[] = [];
  const walk = (x: unknown): void => {
    if (Array.isArray(x)) x.forEach(walk);
    else if (x && typeof x === "object") {
      for (const [k, v] of Object.entries(x)) if (!PROSE_KEYS.has(k)) walk(v);
    } else if (x !== null && x !== undefined) values.push(String(x));
  };
  walk(result);
  return values.join(" ");
}

/** All numbers in the given texts (tool data, tool inputs, the user's question), as positive values. */
export function collectNumbers(texts: string[]): Set<number> {
  const found = new Set<number>();
  for (const t of texts)
    for (const m of stripCommas(t).matchAll(/(\d+(?:\.\d+)?)\s?(million|billion|thousand|[KMB]\b)?/g)) {
      found.add(Number(m[1]));
      if (m[2]) found.add(Number(m[1]) * (SCALE[m[2].toLowerCase()] ?? 1)); // "12.5M" in a note also counts as 12,500,000
    }
  return found;
}

export function checkAnswer(answer: string, known: Set<number>): GuardResult {
  const text = answer.replace(/^\s*\d{1,2}[.)]\s/gm, " "); // list numbering: "1. SFO"
  const unverified: string[] = [];
  for (const m of text.matchAll(NUMBER)) {
    const written = m[1]!.replace(/,$/, "");
    const unit = m[2]?.trim();
    const whole = /^\d+$/.test(written) && !unit;
    const isYear = whole && Number(written) >= 1990 && Number(written) <= 2040;
    const isSmall = whole && (Number(written) <= SMALL_COUNT || DEFINITION_NUMBERS.has(Number(written)));
    if (isYear || isSmall) continue;
    if (!isDerivable(written, unit, known)) unverified.push(m[0].trim());
  }
  return { ok: unverified.length === 0, unverified };
}

// "21.0%" matches 20.99 because the answer wrote one decimal: the allowed error is one unit of the last digit written.
function isDerivable(written: string, unit: string | undefined, known: Set<number>): boolean {
  const scale = unit ? (SCALE[unit.toLowerCase()] ?? 1) : 1;
  const digits = written.split(".")[1]?.length ?? 0;
  const value = Number(stripCommas(written)) * scale;
  const tolerance = 10 ** -digits * scale + 1e-9;
  for (const x of known) {
    if (Math.abs(x - value) <= tolerance) return true;
    if (unit === "%" && Math.abs(x * 100 - value) <= tolerance) return true; // the tool gave a fraction
  }
  return false;
}
