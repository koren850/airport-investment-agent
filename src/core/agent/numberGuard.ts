// Spec: MASTER 3.4 + 05 C3-C6 / E1-E3

export interface GuardResult {
  ok: boolean;
  unverified: string[]; // numbers as written in the answer
}

/** All numbers found in tool outputs (JSON strings) for this turn, normalised. */
export function collectNumbers(_toolOutputs: string[]): Set<number> {
  throw new Error("TODO");
}

export function checkAnswer(_answer: string, _known: Set<number>, _allow: { userText?: string } = {}): GuardResult {
  throw new Error("TODO");
}
