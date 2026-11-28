// The number guard: every number in the final answer must come from this turn's tool results.
// It does not judge the text, it only looks at the digits. A number passes when a tool number,
// rounded the way the answer rounds it, gives the same value.

export interface GuardResult {
  ok: boolean;
  unverified: string[]; // the numbers as written in the answer
}

const SMALL_COUNT = 12; // "top 3", "12 months": bare whole numbers up to this are not checked

// A number, an optional unit (% or K/M/B or a word), and nothing letter-like glued to either end
// (that is a code such as B6, A320, 20th).
const NUMBER = /(?<![A-Za-z\d.,])(\d[\d,]*(?:\.\d+)?)(%|\s?(?:[KMB]\b|million|billion|thousand|מיליון|מיליארד|אלף))?(?![A-Za-z\d])/gu;
const SCALE: Record<string, number> = { K: 1e3, thousand: 1e3, אלף: 1e3, M: 1e6, million: 1e6, מיליון: 1e6, B: 1e9, billion: 1e9, מיליארד: 1e9 };

const stripCommas = (s: string) => s.replace(/(\d),(?=\d{3}(?!\d))/g, "$1");

/** All numbers in the given texts (tool results, tool inputs, the user's question), as positive values. */
export function collectNumbers(texts: string[]): Set<number> {
  const found = new Set<number>();
  for (const t of texts) for (const m of stripCommas(t).matchAll(/\d+(?:\.\d+)?/g)) found.add(Number(m[0]));
  return found;
}

export function checkAnswer(answer: string, known: Set<number>): GuardResult {
  const text = answer.replace(/^\s*\d{1,2}[.)]\s/gm, " "); // list numbering: "1. SFO"
  const unverified: string[] = [];
  for (const m of text.matchAll(NUMBER)) {
    const written = m[1]!.replace(/,$/, "");
    const unit = m[2]?.trim();
    const isYear = /^(19|20)\d\d$/.test(written);
    const isSmall = /^\d+$/.test(written) && Number(written) <= SMALL_COUNT && !unit;
    if (isYear || isSmall) continue;
    if (!isDerivable(written, unit, known)) unverified.push(m[0].trim());
  }
  return { ok: unverified.length === 0, unverified };
}

// "21.0%" matches 20.99 because the answer wrote one decimal: the allowed error is one unit of the last digit written.
function isDerivable(written: string, unit: string | undefined, known: Set<number>): boolean {
  const scale = unit ? (SCALE[unit] ?? 1) : 1;
  const digits = written.split(".")[1]?.length ?? 0;
  const value = Number(stripCommas(written)) * scale;
  const tolerance = 10 ** -digits * scale + 1e-9;
  for (const x of known) {
    if (Math.abs(x - value) <= tolerance) return true;
    if (unit === "%" && Math.abs(x * 100 - value) <= tolerance) return true; // the tool gave a fraction
  }
  return false;
}
