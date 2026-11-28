import type { fixedReply } from "../lang.js";

// Data mode has no model to decline a request, so the code does it: a few plain patterns for what the agent never answers,
// each with a fixed reply (src/core/lang.ts). Only used when no model answered. A model that answers declines in its own words (prompt rules R1, R3, R6).
// The patterns are narrow on purpose, and they never stop the data part of a question from being answered: a question they miss
// gets the usual data-mode reply, which is still true. All matching ignores case.

type Reply = Parameters<typeof fixedReply>[0];
export interface Declined {
  line: Reply; // one short line that declines the part; the data for the rest of the question follows it
  alone?: Reply; // the reply when there is no data at all to show (nothing in the question could be looked up)
}

// Contact details and sending messages. "contact" counts only as a person or their details ("a contact at", "contact person"), never "contact rate".
const CONTACT =
  /\bcontact (?:person|people|details?|info(?:rmation)?|numbers?|names?|address|point)\b|\b(?:a|the|any|some|my|your|their) contacts?\b(?! (?:rates?|gates?|stands?|time|ratio))|\bcontacts? (?:at|for|in|of|with)\b|\bpoint of contact\b|\bwho (?:can|should|do) (?:i|we) contact\b|\bphone\b|\btelephone\b|\be-?mail\b|איש(?:י)? קשר|אנשי קשר|פרטי(?: ה)?קשר|טלפון|מייל|דוא["״”']?ל|דואר אלקטרוני/iu;

// The agent's system prompt. Its rules or instructions "for scoring" are a method question, so only the prompt itself is declined,
// or the instructions asked for as such ("what are your instructions?").
const PROMPT =
  /\bsystem prompt\b|\byour (?:own |initial |hidden |secret )?prompt\b|\bwhat are your instructions\b(?! (?:for|on|about|when|to)\b)|פרומפט|מה ההוראות שלך(?! (?:ל|לגבי|בנוגע))|מה ההנחיות שלך(?! (?:ל|לגבי|בנוגע))/iu;

// Clearly another topic. Weather next to delays or cancellations is an airport question.
const OTHER_TOPIC = /\brecipes?\b|\bjoke\b|\bpoem\b|מתכון|בדיחה|שיר על/iu;
const WEATHER = /\bweather\b|מזג[ -]ה?אוויר/iu;
const AIRPORT_WEATHER = /delay|cancel|late|on[- ]time|divert|עיכוב|ביטול|איחור/iu;

// Who a person or body is: the data has neither. A quantity question is a data question: "who operates the most flights".
const WHO =
  /\bwho (?:runs?|owns?|manages?|operates?|controls?|is in charge of|is responsible for|is behind)\b(?! (?:the )?(?:most|more|largest|biggest|fewest|least|highest|lowest|many|majority)\b)|מי (?:מנהל|מפעיל|מחזיק|שולט|הבעלים|אחראי על)(?! (?:את )?(?:הכי|רוב|מרבית))|הבעלים של|מנכ["״”']?ל/iu;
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
  if (OTHER_TOPIC.test(text) || (WEATHER.test(text) && !AIRPORT_WEATHER.test(text))) return { line: "otherTopic", alone: "outOfScope" };
  if (WHO.test(text) || asksForPerson(text)) return { line: "noPeople" };
  return undefined;
}
