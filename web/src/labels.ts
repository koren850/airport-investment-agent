// The static words around an answer, in the answer's language. The answer text itself comes from the model.
export type Lang = "he" | "en";

const EN = {
  assumptions: "Assumptions and limits",
  readAloud: "Read aloud",
  stopReading: "Stop reading",
  terminal: "Same answer from the terminal:",
  details: "Sources, model and trace",
  sources: "Sources",
  dataThrough: "data through",
  model: "Model",
  tokens: "tokens",
};
export type Labels = typeof EN;

const HE: Labels = {
  assumptions: "הנחות ומגבלות",
  readAloud: "הקראה",
  stopReading: "עצור הקראה",
  terminal: "אותה תשובה מהטרמינל:",
  details: "מקורות, מודל ומעקב",
  sources: "מקורות",
  dataThrough: "נתונים עד",
  model: "מודל",
  tokens: "טוקנים",
};

export const labelsFor = (lang: Lang): Labels => (lang === "he" ? HE : EN);
export const dirFor = (lang: Lang): "rtl" | "ltr" => (lang === "he" ? "rtl" : "ltr");
