import { spokenSummary } from "../../../src/core/lang.js";

// Pure helpers for reading an answer aloud. The browser part is in useSpeechOutput.ts.

export type SpeechLang = "he-IL" | "en-US";
export interface VoiceLike { lang: string; name: string; localService?: boolean }

/** What is read aloud: the first paragraph, without symbols and links, about 300 characters at most. */
export function speechText(reply: string, max = 300): string {
  const noLinks = reply.replace(/https?:\/\/\S+/g, "").replace(/\[([^\]]*)\]\([^)]*\)/g, "$1");
  return spokenSummary(noLinks, max).replace(/[~^<>{}[\]\\/=+]|[-•]{2,}/g, " ").replace(/\s+/g, " ").trim();
}

/** The best installed voice for the language, or undefined. An exact locale beats the bare language; an on-device voice beats a network one. */
export function pickVoice<T extends VoiceLike>(voices: T[], lang: SpeechLang): T | undefined {
  const norm = (l: string) => l.replace("_", "-").toLowerCase();
  const want = lang.toLowerCase();
  const base = want.slice(0, 2);
  const rank = (v: T) => (norm(v.lang) === want ? 0 : norm(v.lang).startsWith(base) ? 2 : 9) + (v.localService ? 0 : 1);
  return voices.filter((v) => rank(v) < 9).sort((a, b) => rank(a) - rank(b))[0];
}

export const speechLangOf = (lang: "he" | "en"): SpeechLang => (lang === "he" ? "he-IL" : "en-US");

export const NO_HEBREW_NOTE = "No Hebrew voice is installed in this browser, so the answer is read with a default voice and may sound wrong. Add a Hebrew voice in the system speech settings.";
