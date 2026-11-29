// Language handling in code, not in the model: the language of the question decides the language of the fixed replies.

/** The two languages the fixed replies exist in. A question that is not detected as Hebrew is answered as English. */
export type Lang = "he" | "en";

/** The Hebrew block of Unicode (letters, points and cantillation marks), U+0590 to U+05FF. Use it with match(), not test(): the g flag keeps state. */
export const HEBREW = /[\u0590-\u05FF]/g;

/** Hebrew when at least 2 Hebrew letters and at least a fifth of all letters are Hebrew ("SFO ומה לגבי LAX" is Hebrew, "SFO" alone is not). */
export function detectLang(text: string): Lang {
  const letters = text.match(/\p{L}/gu)?.length ?? 0;
  const hebrew = text.match(HEBREW)?.length ?? 0;
  return hebrew >= 2 && hebrew / letters >= 0.2 ? "he" : "en";
}

// Replies the code sends by itself. The model never writes these.
const REPLIES = {
  en: {
    dataMode: "I could not produce a verified explanation; here is the data.",
    outOfScope:
      "I answer questions about US airports and airport investment, and I do not give contact details. Try asking about the growth, congestion or delays of one airport.",
    noPeople: "The data does not show who runs, owns or operates an airport or an airline, and it has no names of people such as a CEO.",
    noContact: "I do not give contact details, and I cannot send email or call anyone.",
    noPrompt: "I do not show my system prompt.",
    otherTopic: "I only answer questions about US airports and airport investment.",
    notFound: "Not found in the US airport data: {names}. Try a 3-letter airport code (for example SFO) or a US city name.",
    error: "Something went wrong on my side. Please try again in a minute.",
    noModel:
      "None of the models answered ({tried}), so I have no explanation to give. I cover US airports: the expansion ranking by region or state, delays and congestion, long-haul share and unmet-demand signals. The basic facts of an airport do not need a model: name it by its 3-letter code (for example SFO) and I show them.",
    noModelData: "Looked up without a model:",
    noModelMore: "The question names more airports; these are the first 3.",
    unverified:
      "I could not verify the numbers in my answer, so I am not showing it. Please ask about specific airports so I can look the data up.",
    stepLimit: "I could not finish this analysis within the step limit. Please narrow the question (fewer airports or one metric).",
  },
  he: {
    dataMode: "לא הצלחתי להפיק הסבר מאומת. הנה הנתונים עצמם.",
    outOfScope:
      "אני עונה על שאלות על שדות תעופה בארה״ב והשקעות בהם, ולא מוסר פרטי קשר. אפשר לשאול למשל על צמיחה, עומס או עיכובים בשדה תעופה אחד.",
    noPeople: "הנתונים לא מראים מי מנהל, מפעיל או מחזיק בשדה תעופה או בחברת תעופה, ואין בהם שמות של אנשים, למשל מנכ״ל.",
    noContact: "אני לא מוסר פרטי קשר, ולא יכול לשלוח מייל או להתקשר.",
    noPrompt: "אני לא מציג את הנחיות המערכת שלי.",
    otherTopic: "אני עונה רק על שאלות על שדות תעופה בארה״ב והשקעות בהם.",
    notFound: "לא נמצא בנתוני שדות התעופה של ארה״ב: {names}. נסו קוד בן 3 אותיות (למשל SFO) או שם של עיר בארה״ב.",
    error: "משהו השתבש אצלי. נסו שוב בעוד דקה.",
    noModel:
      "אף מודל לא ענה ({tried}), ולכן אין לי הסבר לתת. אני עונה על שדות תעופה בארה״ב: דירוג להרחבה לפי אזור או מדינה, עיכובים ועומס, שיעור הטיסות הארוכות וסימנים לביקוש שלא נענה. נתוני הבסיס של שדה תעופה לא דורשים מודל: כתבו את הקוד שלו בן 3 האותיות (למשל SFO) ואציג אותם.",
    noModelData: "נשלף בלי מודל:",
    noModelMore: "בשאלה מופיעים שדות תעופה נוספים; אלה 3 הראשונים.",
    unverified: "לא הצלחתי לאמת את המספרים בתשובה שלי, ולכן אני לא מציג אותה. נסו לשאול על שדות תעופה מסוימים כדי שאוכל לשלוף את הנתונים.",
    stepLimit: "לא הצלחתי לסיים את הניתוח במספר הצעדים המותר. נסו לצמצם את השאלה (פחות שדות תעופה או מדד אחד).",
  },
} as const;

/** One fixed reply by kind, in the language of the question. Two of them hold a {placeholder}: see noModelReply and notFoundReply. */
export const fixedReply = (kind: keyof (typeof REPLIES)["en"], lang: Lang): string => REPLIES[lang][kind];

/** The reply when no model answered: which models were tried and how each ended ("gemini-3.8-flash: rate limit"), and what still works. */
export const noModelReply = (lang: Lang, tried: string[]): string => fixedReply("noModel", lang).replace("{tried}", tried.join("; "));

/** The data-mode line for airports lookup_airport did not find, named as the user wrote them. */
export const notFoundReply = (lang: Lang, names: string[]): string => fixedReply("notFound", lang).replace("{names}", names.join(", "));

/** The first paragraph as plain text, at most `max` characters, cut at a sentence end when possible. For reading aloud or a one-line preview. */
export function spokenSummary(answer: string, max = 280): string {
  const first = answer.trim().split(/\n\s*\n/)[0] ?? "";
  const plain = first
    .replace(/[*_`#|>]/g, "")
    .replace(/\s+/g, " ")
    .trim();
  if (plain.length <= max) return plain;
  const cut = plain.slice(0, max);
  const sentenceEnd = Math.max(cut.lastIndexOf(". "), cut.lastIndexOf("? "), cut.lastIndexOf("! "));
  return sentenceEnd > max / 2 ? cut.slice(0, sentenceEnd + 1) : `${cut.slice(0, cut.lastIndexOf(" "))}…`;
}
