// The static words around an answer, in the answer's language. The answer text itself comes from the model.
export type Lang = "he" | "en";

const EN = {
  assumptions: "Assumptions and limits",
  readAloud: "Read aloud",
  stopReading: "Stop reading",
  terminal: "Same answer from the terminal:",
  details: "Model and trace",
  sources: "Sources",
  dataThrough: "data through",
  model: "Model",
  tokens: "tokens",
  agent: "Agent",
  copy: "Copy",
  copied: "Copied",
  attempts: "Model attempts",
  toolsCalled: "Tools called",
  rawTrace: "Raw trace",
  steps: "steps",
};
export type Labels = typeof EN;

const HE: Labels = {
  assumptions: "הנחות ומגבלות",
  readAloud: "הקראה",
  stopReading: "עצור הקראה",
  terminal: "אותה תשובה מהטרמינל:",
  details: "מודל ומעקב",
  sources: "מקורות",
  dataThrough: "נתונים עד",
  model: "מודל",
  tokens: "טוקנים",
  agent: "הסוכן",
  copy: "העתקה",
  copied: "הועתק",
  attempts: "ניסיונות מודל",
  toolsCalled: "כלים שנקראו",
  rawTrace: "מעקב גולמי",
  steps: "צעדים",
};

export const labelsFor = (lang: Lang): Labels => (lang === "he" ? HE : EN);
export const dirFor = (lang: Lang): "rtl" | "ltr" => (lang === "he" ? "rtl" : "ltr");
