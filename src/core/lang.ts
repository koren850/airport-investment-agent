// Language handling in code, not in the model: the language of the question decides the language of the fixed replies.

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
    error: "Something went wrong on my side. Please try again in a minute.",
    noModel: "No model is available right now. Please try again in a minute.",
    unverified:
      "I could not verify the numbers in my answer, so I am not showing it. Please ask about specific airports so I can look the data up.",
    stepLimit: "I could not finish this analysis within the step limit. Please narrow the question (fewer airports or one metric).",
  },
  he: {
    dataMode: "לא הצלחתי להפיק הסבר מאומת. הנה הנתונים עצמם.",
    outOfScope:
      "אני עונה על שאלות על שדות תעופה בארה״ב והשקעות בהם, ולא מוסר פרטי קשר. אפשר לשאול למשל על צמיחה, עומס או עיכובים בשדה תעופה אחד.",
    error: "משהו השתבש אצלי. נסו שוב בעוד דקה.",
    noModel: "אין כרגע מודל זמין. נסו שוב בעוד דקה.",
    unverified: "לא הצלחתי לאמת את המספרים בתשובה שלי, ולכן אני לא מציג אותה. נסו לשאול על שדות תעופה מסוימים כדי שאוכל לשלוף את הנתונים.",
    stepLimit: "לא הצלחתי לסיים את הניתוח במספר הצעדים המותר. נסו לצמצם את השאלה (פחות שדות תעופה או מדד אחד).",
  },
} as const;

export const fixedReply = (kind: keyof (typeof REPLIES)["en"], lang: Lang): string => REPLIES[lang][kind];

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
