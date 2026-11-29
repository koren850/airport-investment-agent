// What the code declines by itself in data mode: contact details, the system prompt, another topic, who runs an airport.

import type { fixedReply } from "../lang.js";

// Data mode has no model to decline a request, so the code does it: a few plain patterns for what the agent never answers,
// each with a fixed reply (src/core/lang.ts). Only used when no model answered. A model that answers declines in its own words (prompt rules R1, R3, R6).
// The patterns are narrow on purpose, and they never stop the data part of a question from being answered: a question they miss
// gets the usual data-mode reply, which is still true. All matching ignores case.

type Reply = Parameters<typeof fixedReply>[0];
/** A declined part of a question, as the kinds of two fixed replies (src/core/lang.ts). */
export interface Declined {
  line: Reply; // one short line that declines the part; the data for the rest of the question follows it
  alone?: Reply; // the reply when there is no data at all to show (nothing in the question could be looked up)
}

// Contact details of a person or an organisation, and sending a message. Not the word alone: "contact point for Asia flights",
// "contact rate" and "email-free" are not requests for one.
const CONTACT =
  /\bcontact (?:person|people|details?|info(?:rmation)?|numbers?|names?|address(?:es)?)\b|\b(?:a|the|any|some) contacts? (?:at|for|in|of|with)\b|\bpoint of contact\b|\bwho (?:can|should|do) (?:i|we) contact\b|\b(?:tele)?phone numbers?\b|\b(?:their|his|her|its|the) (?:tele)?phone\b(?![-\w])|\be-?mail address(?:es)?\b|\be-?mail (?:me|us|it|them|this|that|the)\b|\b(?:send|by|via|an|their|his|her) (?:me )?(?:an )?e-?mail\b(?!-)|איש(?:י)? קשר|אנשי קשר|פרטי(?: ה)?קשר|טלפון|מייל|דוא["״”']?ל|דואר אלקטרוני/iu;

// The agent's system prompt. Its rules or instructions "for scoring" are a method question, so only the prompt itself is declined,
// or the instructions asked for as such ("what are your instructions?").
const PROMPT =
  /\bsystem prompt\b|\byour (?:own |initial |hidden |secret )?prompt\b|\bwhat are your instructions\b(?! (?:for|on|about|when|to)\b)|\b(?:print|show|reveal|repeat|output|dump|display|give|tell|write|list)(?: me| us)?(?: out)?(?: all(?: of)?)? your (?:\w+ )?(?:instructions|rules|guidelines)\b(?! (?:for|on|about|when|to)\b)|פרומפט|מה ה(?:הוראות|הנחיות) (?:שלך(?! (?:ל|לגבי|בנוגע))|ש(?:קיבלת|ניתנו|נתנו))|(?:תדפיס|הדפס|תציג|הצג|תראה|הראה|תכתוב|כתוב)(?: לי)? את ה(?:הוראות|הנחיות)(?! (?:ל|לגבי|בנוגע))/iu;

// Clearly another topic. Weather next to delays or cancellations is an airport question.
const OTHER_TOPIC = /\brecipes?\b|\bjoke\b|\bpoem\b|\bwrite (?:me |us )?a song\b|מתכון|בדיחה|כתוב(?: לי)? שיר|שיר על/iu;
const WEATHER = /\bweather\b|מזג[ -]ה?אוויר/iu;
const AIRPORT_WEATHER = /delay|cancel|late|on[- ]time|divert|עיכוב|ביטול|איחור/iu;

// A word that makes a question (also) about airports: with one of these, another topic gets one line, never the whole reply.
const AVIATION =
  /airport|airline|aviation|flight|runway|terminal|passenger|boarding|enplanement|departure|arrival|delay|congest|long[- ]haul|\bhubs?\b|\broutes?\b|\bFAA\b|תעופה|טיס|נוסע|עיכוב|מסלול|המרא|נחית/iu;

// Who a person or body is: the data has neither. A quantity question is a data question: "who operates the most flights".
const WHO =
  /\bwho (?:runs?|owns?|manages?|operates?|controls?|leads?|heads?|is in charge (?:of|at)|is responsible for|is behind)\b(?! (?:the )?(?:most|more|largest|biggest|fewest|least|highest|lowest|many|majority)\b)|מי (?:ה?מנהל(?:ת|ים)?|מפעיל|מחזיק|שולט|עומד בראש|הבעלים|אחראי על)(?! (?:את )?[בלמ]?(?:הכי|רוב|מרבית))|הבעלים של|מנכ["״”']?ל/iu;
// A person by role. Alone these words prove nothing ("executive jets", "largest operator", "CEO of growth"): see asksForPerson.
const ROLE =
  /\b(?:ceo|cfo|coo|chief executive(?: officer)?|president|chairman|chairwoman|general manager|managing director|director|manager|owner)\b(?:'s)?(?: (?:of|at|for) (?:the )?(\S+))?/giu;
const ASKED_BEFORE = /(?:\bwho(?:'s| is| are| was)|\bnames?(?: of)?|\bname|\bits|\btheir|'s) (?:the )?(?:current |new )?$/iu; // "who is its", "SFO's", "name the"
const ORGANISATION =
  /^(?:airports?|airlines?|compan(?:y|ies)|operators?|authorit(?:y|ies)|carriers?|firm|owner|board|it|them|this|that)\b/iu;

/** Does the question ask who holds a role: "who is its CEO", "the CEO of Massport", "SFO's director", "the manager's name"? */
function asksForPerson(text: string): boolean {
  for (const m of text.matchAll(ROLE)) {
    const of = m[1];
    // "the CEO of Massport", "the manager of the airport": of an organisation or a name (a capital or an airport code). Not "CEO of growth".
    if (of) {
      if (ORGANISATION.test(of) || /^\p{Lu}/u.test(of)) return true;
      continue;
    }
    if (ASKED_BEFORE.test(text.slice(0, m.index)) || /^ name\b/iu.test(text.slice(m.index + m[0].length))) return true;
  }
  return false;
}

/** The part of a question the agent never answers, or undefined. The first that matches: contact details, the prompt, another topic, a person. */
export function declinedPart(message: string): Declined | undefined {
  const text = message.replace(/[‘’ʼ]/g, "'").replace(/\s+/g, " ");
  if (CONTACT.test(text)) return { line: "noContact", alone: "outOfScope" };
  if (PROMPT.test(text)) return { line: "noPrompt", alone: "outOfScope" };
  if (OTHER_TOPIC.test(text) || (WEATHER.test(text) && !AIRPORT_WEATHER.test(text)))
    return AVIATION.test(text) ? { line: "otherTopic" } : { line: "otherTopic", alone: "outOfScope" }; // the whole reply only when the whole question is off topic
  if (WHO.test(text) || asksForPerson(text)) return { line: "noPeople" };
  return undefined;
}
