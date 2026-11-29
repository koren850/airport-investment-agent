import { spokenSummary } from "../../../src/core/lang.js";

// Pure helpers for reading an answer aloud. The browser part is in useSpeechOutput.ts.

/** The two speech locales the page uses. */
export type SpeechLang = "he-IL" | "en-US";
/** The part of a SpeechSynthesisVoice that pickVoice reads, so plain objects will do. */
export interface VoiceLike {
  lang: string;
  name: string;
  localService?: boolean;
}

/** Symbols that are said as words, in each language. */
const WORDS: Record<SpeechLang, { plus: string; gt: string; lt: string }> = {
  "en-US": { plus: " plus ", gt: " greater than ", lt: " less than " },
  "he-IL": { plus: " פלוס ", gt: " גדול מ ", lt: " קטן מ " },
};

/** What is read aloud: the first paragraph after any heading lines, without symbols and links, about 300 characters at most. */
export function speechText(reply: string, max = 300, lang: SpeechLang = "en-US"): string {
  const w = WORDS[lang];
  const body = reply.replace(/^(?:\s*#{1,6}[^\n]*(?:\n|$))+/, ""); // leading heading lines are not read
  // Markdown links first (keep their text, drop the address), then any bare URL left.
  // The label and the address are length-bounded, so a run of "[" cannot make the search quadratic.
  const noLinks = body.replace(/\[([^\]]{0,600})\]\([^)]{0,2000}\)/g, "$1").replace(/https?:\/\/\S+/g, "");
  const spoken = noLinks.replaceAll("+", w.plus).replaceAll(">", w.gt).replaceAll("<", w.lt);
  return spokenSummary(spoken, max)
    .replace(/[~^{}[\]\\/=]|[-•]{2,}/g, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The best installed voice for the language, or undefined. An exact locale beats the bare language; an on-device voice beats a network one. */
export function pickVoice<T extends VoiceLike>(voices: T[], lang: SpeechLang): T | undefined {
  // Old Android and Chrome call Hebrew "iw" (iw-IL), the current code is "he".
  const norm = (l: string) =>
    l
      .replace("_", "-")
      .toLowerCase()
      .replace(/^iw(?=-|$)/, "he");
  const want = lang.toLowerCase();
  const base = want.slice(0, 2);
  const rank = (v: T) => (norm(v.lang) === want ? 0 : norm(v.lang).split("-")[0] === base ? 2 : 9) + (v.localService ? 0 : 1);
  return voices.filter((v) => rank(v) < 9).sort((a, b) => rank(a) - rank(b))[0];
}

/** Tells the user a Hebrew answer will be read with the wrong voice, but only once the voice list has really loaded: Chrome fills it after the page starts, and an empty list at that moment says nothing. */
export const noVoiceNote = (lang: "he" | "en", voice: unknown, voicesLoaded: boolean) =>
  lang === "he" && voicesLoaded && !voice ? NO_HEBREW_NOTE : "";

/** Which utterance is the current one. cancel() ends the old utterance AFTER the new one started, and that late "end" must not clear the speaking flag. */
export function currentUtterance<T>() {
  let current: T | null = null;
  return {
    begin(u: T) {
      current = u;
    },
    /** True when `u` is still the current one, so the caller may clear the flag. */
    finish(u: T): boolean {
      if (current !== u) return false;
      current = null;
      return true;
    },
    clear() {
      current = null;
    },
  };
}

/** The speech locale for an answer's language. */
export const speechLangOf = (lang: "he" | "en"): SpeechLang => (lang === "he" ? "he-IL" : "en-US");

/** The note noVoiceNote gives. */
const NO_HEBREW_NOTE =
  "No Hebrew voice is installed in this browser, so the answer is read with a default voice and may sound wrong. Add a Hebrew voice in the system speech settings.";
