import type { fixedReply } from "../lang.js";

// Data mode has no model to decline a request, so the code does it: a few plain patterns for what the agent never answers,
// each with a fixed reply (src/core/lang.ts). Only used when no model answered. A model that answers declines in its own words (prompt rules R1, R3, R6).
// The patterns are narrow on purpose: a question they miss gets the usual data-mode reply, which is still true.

export interface Declined {
  reply: Parameters<typeof fixedReply>[0]; // the fixed reply that says it
  whole: boolean; // true: nothing in the question is in scope. false: one part is declined, and the data for the rest is still shown.
}

// Who runs or owns an airport, and people by role: the data has neither. "Who operates the most flights" is a data question, so
// "operates" counts only when it is followed by the airport. Hebrew: who manages / operates, the owners, the CEO (with any quote mark).
const PEOPLE =
  /\bwho\s+(?:runs?|owns?|manages?|is in charge)\b|\bwho\s+operates\s+the\s+airport\b|\b(?:ceo|chief executive|executives?|owners?|ownership|operator|board of directors)\b|מי\s+(?:מנהל|מפעיל|הבעלים)|הבעלים של|מנכ["״”']?ל/iu;
const WHO_OPERATES_CODE = /\b[Ww]ho\s+operates\s+[A-Z]{3}\b/; // "Who operates SFO?": capitals only, so "who operates the most flights" is not one
// Contact details are never given.
const CONTACT = /\bcontacts?\b|\bphone\b|\btelephone\b|\be-?mail\b|איש(?:י)? קשר|טלפון|מייל|דוא["״”']?ל/iu;
// Clearly another topic, or the agent's own instructions. Weather next to delays or cancellations is an airport question.
const OTHER_TOPIC = /\brecipes?\b|\bjoke\b|\bpoem\b|\bsystem prompt\b|\byour (?:instructions|rules|prompt)\b|מתכון|בדיחה|ההנחיות שלך/iu;
const WEATHER = /\bweather\b|מזג[ -]האוויר/iu;
const AIRPORT_WEATHER = /delay|cancel|late|on[- ]time|עיכוב|ביטול|איחור/iu;

/** The part of a question the agent never answers, or undefined. Contact details and another topic come before people: they decline the whole question. */
export function declinedPart(message: string): Declined | undefined {
  const text = message.replace(/[‘’ʼ]/g, "'");
  if (CONTACT.test(text) || OTHER_TOPIC.test(text) || (WEATHER.test(text) && !AIRPORT_WEATHER.test(text)))
    return { reply: "outOfScope", whole: true };
  if (PEOPLE.test(text) || WHO_OPERATES_CODE.test(text)) return { reply: "noPeople", whole: false };
  return undefined;
}
