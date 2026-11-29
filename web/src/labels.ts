import { DELAY_TIE_POINTS, FLAGS, type Flag, type Input, type Weights } from "../../src/core/scoring/config.js";
import { DATA_YEAR, OTP_WINDOW_LABEL } from "../../src/core/data/period.js";
import { BASE, NOTES } from "../../src/core/tools/baseNotes.js";

// The static words around an answer, in the answer's language. The answer text itself comes from the model;
// text that comes from the tools (source titles, most assumption lines) and codes (IATA) stay as they are.
// A flag is shown by a plain label; its id appears only in a tooltip and in the score breakdown.
/** The languages an answer can be in. */
export type Lang = "he" | "en";

/** The colour group ids, as in mapGroups.ts. */
type GroupId = "strong" | "watch" | "low" | "airside" | "law" | "other";
/** The verdict rule ids of the scoring (VerdictRule), as plain strings: a row from the server may carry none. */
type Rule = string | undefined;

// A flag in words: a short label for the table (flags), and the test behind it for the tooltip and the breakdown (flagWhy).
const flagIds = Object.keys(FLAGS) as Flag[];
const isFlag = (id: string): id is Flag => id in FLAGS;
/** The words for a flag id. An id this page does not know (a newer server) is shown as it is. */
export const flagText = (t: Labels, id: string): { label: string; why: string } =>
  isFlag(id) ? { label: t.flags[id], why: t.flagWhy[id] } : { label: id, why: id };

const EN = {
  assumptions: "Assumptions and limits",
  flags: {
    cap_binds: "Legal cap reached",
    cap_near: "Near a legal cap, or gates capped",
    slot_controlled: "Slot controlled",
    airside_delay: "Airfield delays",
    airside_event: "Delays from a temporary event",
    recent_project: "Capacity just added",
    short_runway: "Short runway",
    curfew: "Night curfew",
    carrier_concentration: "One dominant airline",
    seasonal: "Seasonal peak",
    cargo_hub: "Cargo hub",
    small_base: "Very small airport",
  } as Record<Flag, string>,
  flagWhy: Object.fromEntries(flagIds.map((id) => [id, FLAGS[id].reason])) as Record<Flag, string>,
  readAloud: "Read aloud",
  conversation: "Conversation",
  yourQuestion: "Your question",
  placeholder: "Ask about US airports",
  examplesLabel: "Example questions",
  speak: "Click or hold to speak",
  stopListening: "Listening. Click to stop",
  listening: "Listening...",
  voiceMode: "Voice mode",
  voiceModeMore: "read the answer aloud after a spoken question",
  stop: "Stop",
  askBtn: "Ask",
  speechLang: "speech language",
  footNote:
    "Public data only. Access is restricted, and your questions and the answers are logged with your signed-in email. Voice audio goes to Chrome's speech service.",
  footLink: "How it was tested",
  stopReading: "Stop reading",
  terminal: "Same answer from the terminal:",
  details: "Model and trace",
  sources: "Sources",
  dataThrough: "data through",
  model: "Model",
  tokens: "tokens",
  agent: "Agent",
  answeredBy: "The model that wrote this answer",
  backup: "backup",
  dataOnly: "no model",
  copy: "Copy",
  copied: "Copied",
  attempts: "Model attempts",
  toolsCalled: "Tools called",
  rawTrace: "Raw trace",
  steps: "steps",

  // while the answer is on its way, and when it fails
  analysing: "Analysing data",
  thinkingNote: (seconds: number) => `The agent queries the airport data, then writes the answer. The time limit is ${seconds} seconds.`,
  errorTitle: "The question could not be answered",
  tryAgain: "Try again",

  // ranking: tiles, tables
  na: "n/a",
  hubs: { L: "Large hubs", M: "Medium hubs", S: "Small hubs", N: "Non-hubs" } as Record<string, string>,
  /** `national` is false when the national place is not known: the table then counts inside itself and must not say "nationally". */
  classNote: (n: number, national: boolean, size?: number) =>
    `${n} ${n === 1 ? "airport" : "airports"}, ranked within this class${national ? ` nationally${size ? ` (of ${size})` : ""}` : ""}`,
  rankOf: (rank: number, size: number) => `${rank} of ${size} in this hub class, nationally`,
  rankTitle: (national: boolean): string => (national ? "National rank within the hub class" : "Rank within the hub class, in this table"),
  colAirport: "Airport",
  colScore: "Score",
  colVerdict: "Verdict",
  colRange: "Range",
  colConfidence: "Confidence",
  colAdded: "Added boardings",
  colFlags: "Flags",
  tileRanked: "Airports ranked",
  tileStrong: "Strong candidates",
  tileAdded: "Added boardings by 2035, strong candidates",
  scrollHint: "Scroll sideways for added boardings and flags",
  showBreakdown: "Show how this score is made",
  /** The verdict of a row. English keeps the text the scoring returned. */
  verdict: (_rule: Rule, text: string) => text,

  // map
  groups: {
    strong: "Strong candidate",
    watch: "Watchlist",
    low: "Low priority",
    airside: "Airside constrained",
    law: "Cap, curfew or slots",
    other: "Not now or not ranked",
  } as Record<GroupId, string>,
  mapTitle: "Map of US airports",
  mapDesc:
    "Each dot is a US hub airport, coloured by verdict and sized by added boardings to 2035. The lists and tables next to the map name the same airports.",
  score: "score",
  dotSize: "Dot size: added boardings to 2035",
  /** The legend's tooltips: what each verdict means, in plain words (the rules are in src/core/scoring/score.ts, verdict()). */
  groupHelp: {
    strong: "Score 65 or more, and its limits cut it by 15% at most. Look at these first.",
    watch: "Score 50 to 64, or a higher score held back by a limit. Worth watching.",
    low: "Score under 50: other airports of its size look better.",
    airside: "Runways and air traffic are the bottleneck, not the terminal. A bigger terminal would not add flights.",
    law: "A legal cap, a night curfew or slot rules limit the flights, so a bigger terminal would not add passengers.",
    other: "New capacity opened recently, another limit holds it back for now, or there is too little data to score it.",
  } as Record<GroupId, string>,
  dotSizeHelp: "A bigger dot means more extra passengers boarding by 2035, from the FAA forecast.",
  offMap: "Not on this map:",
  // the map pane and its link with the answers
  mapPane: "Airport map",
  nationalView: "National view",
  viewAll: "All US",
  versus: "vs",
  mapHistory: "Map views of the answers",
  showOnMap: "Show on map",
  onMap: "On the map",
  askAbout: (iata: string) => `Ask about ${iata}`,
  addToQuestion: "Add to question",
  compareWith: "Compare with…",
  comparePick: (iata: string) => `Now pick another airport on the map to compare with ${iata}. Press again to cancel.`,
  legendTitle: "Verdict",
  hideMap: "Hide the map",
  showMap: "Show the map",
  answerReady: (view: string) => `Answer ready. The map shows ${view}.`,
  answerReadyPlain: "Answer ready.",
  adjustWeights: "Adjust weights",
  weightsChanged: "changed",
  // a request that failed, by what went wrong
  errRate: "Too many questions for now",
  errNetwork: "No connection to the server",
  errTimeout: "The answer took too long",
  errAuth: "You may be signed out",
  reload: "Reload the page",
  dataModeTitle: "No model answered: these are the data lines",
  dataModeNote: "The figures come straight from the tools, with no wording by a model. Ask again in a moment for a full answer.",
  // the map pane: the view buttons on it
  mapViews: "Map views",
  chipLower48: "Mainland",
  chipAlaska: "Alaska",
  chipHawaii: "Hawaii",
  chipPuertoRico: "Puerto Rico",
  viewLower48: "Show the mainland US (the 48 contiguous states)",
  viewAlaska: "Show Alaska",
  viewHawaii: "Show Hawaii",
  viewPuertoRico: "Show Puerto Rico and the US Virgin Islands",
  mapZoomIn: "Zoom in",
  mapZoomOut: "Zoom out",

  // weight sliders
  weightsLegend: "Score weights",
  sortNote: (by: string) =>
    `Ordered by ${by}, as asked. # is the score's place in its class, so the weights move # and the verdicts, not this order.`,
  sortNames: {
    growth2019: "boardings growth since 2019",
    enplanements: "boardings",
    addedEnplanements: "boardings added by 2035",
  } as Record<string, string>,
  sortedByScore: "Ordered by score.",
  sortByScore: "Order by score",
  weights: { growth: "Growth", pressure: "Terminal pressure", scale: "Scale", mix: "Carrier mix", size: "Size prior" } as Record<
    keyof Weights,
    string
  >,
  weightDefault: (pct: number) => `default ${pct}%`,
  weightAsked: (asked: number, pct: number) => `from your question: ${asked}% (default ${pct}%)`,
  weightsFoot: "Re-ranked in your browser with the same code the server and CLI use - no model call. Weights are re-scaled to 100%.",
  weightsUnusable: "Growth, pressure, scale and mix are all 0, so the starting weights are used.",
  reset: "Reset",
  rankingTerminal: "Same ranking from the terminal:",

  // score breakdown
  breakdownFor: (iata: string) => `Score breakdown for ${iata}`,
  notRanked: "not ranked",
  range: "range",
  close: "Close",
  confidenceLine: (pct: number) => `Confidence ${pct}% (data completeness only). Verdict:`,
  baseCaption: "Base score = weighted mean of the sub-scores",
  headPart: "Part",
  headInputs: "Inputs: value, percentile among same-size airports",
  headSub: "Sub-score",
  headWeight: "Weight",
  headContribution: "Contribution",
  inputs: {
    cagr19: "Boardings growth since 2019 (per year)",
    cagr2y: "Boardings growth, last 2 years (per year)",
    tafCagr: "FAA forecast growth to 2035 (per year)",
    loadFactor: "Load factor",
    upgauge: "Seats per flight vs 2019 (change)",
    peakRatio: "Annual boardings / peak month",
    enpl: "Boardings 2025",
    topShare: "Top airline share of seats",
  } as Record<Input, string>,
  percentile: (n: number) => `percentile ${n}`,
  missing: "missing",
  inverted: "(inverted: a high share scores low)",
  sizeJudgement: (hub: string) => `Judgement by hub class ${hub}, not data (not in confidence)`,
  leftOut: "left out",
  baseTotal: "Base (sum of contributions)",
  multiplierLine: (m: string, score: string) => `Multiplier ${m}: score = base x multiplier = ${score}`,
  noFlags: "No flags apply: factor 1.",
  factor: "factor",
  reportedFact: "(reported, unverified seed fact: shown but does not move the score)",
  // why the verdict is what it is, by verdict rule (C6)
  whyInsufficient: (conf: number, min: number) => `confidence ${conf}% is under ${min}%: not ranked`,
  whyLaw: (m: string, limit: number) =>
    `the legal flags alone multiply to ${limit} or under (multiplier ${m} with every flag): the legal limit decides the verdict`,
  whyConstraint: (m: string, limit: number) => `multiplier ${m} is under ${limit}: constraints decide the verdict`,
  whyStrong: (score: number | null, min: number, m: string, minM: number) =>
    `score ${score} is at least ${min} and multiplier ${m} at least ${minM}`,
  whyDampened: (score: number | null, min: number, m: string, minM: number) =>
    `score ${score} is at least ${min}, but multiplier ${m} is under ${minM}, so it is not called strong`,
  whyWatch: (score: number | null, from: number, to: number) => `score ${score} is ${from}-${to}`,
  whyLow: (score: number | null, under: number) => `score ${score} is under ${under}`,
};
/**
 * Every fixed word of the page, by key: plain strings, and functions where a number or a name goes inside the sentence. The English
 * object is the definition; the Hebrew one is typed as Labels, so a key it lacks is a type error.
 */
export type Labels = typeof EN;

/** The Hebrew verdict by rule id. */
const HE_VERDICTS: Record<string, string> = {
  insufficient_data: "אין מספיק נתונים - לא דורג",
  airside: "מגבלה בצד האווירי: לא הזדמנות לטרמינל",
  law: "מוגבל בחוק (תקרה, הגבלת טיסות לילה או סלוטים): לא הזדמנות לטרמינל",
  recent_project: "קיבולת נוספה לאחרונה",
  not_now: "לא כעת",
  strong: "מועמד חזק",
  strong_dampened: "רשימת מעקב",
  watch: "רשימת מעקב",
  low: "עדיפות נמוכה",
};

// Keyed by the exact text in src/core/tools. When a tool line changes, its key no longer matches and the line is shown in English: stale, never wrong.
// The lines of baseNotes.ts are keyed by the constant itself, so those cannot go stale.
const HE_ASSUMPTIONS: Record<string, string> = {
  [BASE[0]!]: `תאריכי הנתונים: נוסעים עולים לפי ה-FAA לשנת ${DATA_YEAR}; טיסות T-100 לשנת ${DATA_YEAR}; נתוני עמידה בזמנים לתקופה ${OTP_WINDOW_LABEL}; תחזית ה-FAA פורסמה במרץ 2026 (שנות כספים).`,
  [NOTES.delayTie]: `שיעורי עיכוב שההפרש ביניהם קטן מ-${DELAY_TIE_POINTS} נקודות אחוז נחשבים שוויון: פער קטן כזה אינו הבדל אמיתי. השוויון נבדק בזוגות: אם A שווה ל-B ו-B שווה ל-C, אין זה אומר ש-A שווה ל-C.`,
  [NOTES.delayRate]:
    "שיעור העיכוב = טיסות שהמריאו או נחתו באיחור של 15 דקות או יותר, חלקי הטיסות שלא בוטלו. רק חברות תעופה מדווחות; סיבת העיכוב אינה מפרידה במדויק בין מסלול למזג אוויר.",
  [NOTES.congestionIndex]:
    "מדד העומס הוא ערך בין 0 ל-100, שנבנה מאחוזונים בין השדות המרכזיים הגדולים והבינוניים. הוא תפעולי בלבד (עיכובים, טיסות למסלול, שיעור תפוסה). תקרות והגבלות טיסות לילה מוצגות לצדו, ולא בתוכו.",
  [NOTES.unmetBound]:
    "ביקוש שלא נענה אי אפשר למדוד ישירות. הפער מול שדות באותה קטגוריית גודל הוא גבול עליון: הוא כולל גם ביקוש חלש, ולא רק קיבולת חסרה.",
  [NOTES.unmetFlags]:
    "הדגלים וההערות מגיעים מהנתונים (עיכובים, מסלול) ומרשימה שנערכה ידנית; כל הערה מציינת אם היא מאומתת, ופריטים שסומנו כ'דווח' אינם מאומתים.",
  [NOTES.temporaryEvent]:
    "אירוע זמני: חלק מחלון 12 החודשים של נתוני העיכובים הוא אירוע חד-פעמי, ולכן נתוני העיכובים מציגים מגבלה מתמשכת כחמורה יותר משהיא.",
  "Each airport has a place inside its hub class nationally under these weights (equal scores share a place), out of the airports of that class that have a score. Scores of different hub classes are not one scale: compare inside a class (the best of each class are listed), and use added boardings for size.":
    "לכל שדה יש מקום ארצי בתוך קטגוריית הגודל שלו לפי המשקלות האלה (ציונים שווים חולקים מקום), מתוך שדות הקטגוריה שיש להם ציון. ציונים של קטגוריות שונות אינם על סולם אחד: השוו בתוך קטגוריה (המובילים בכל קטגוריה מפורטים), ולהשוואת גודל השתמשו בתוספת הנוסעים העולים.",
  "US airports only, passenger terminals only. The FAA counts boardings (enplanements): passengers getting on a plane. 'Total passengers' counts arrivals too and is about twice the boardings.":
    "שדות תעופה בארצות הברית בלבד, טרמינלים לנוסעים בלבד. ה-FAA סופר נוסעים עולים (מי שעולה למטוס). 'סך הנוסעים' כולל גם את הנוחתים, והוא בערך כפול ממספר הנוסעים העולים.",
  "The score is a screening tool, not a financial return. No construction cost, gates or non-airline revenue in public data.":
    "הציון הוא כלי סינון, לא תשואה כספית. בנתונים הציבוריים אין עלויות בנייה, שערים או הכנסות שאינן מחברות תעופה.",
  "Each airport is ranked against airports of the same FAA size class, nationally. Weights and thresholds are my judgement, not backtested.":
    "כל שדה מדורג מול שדות באותה קטגוריית גודל של ה-FAA, בכל ארצות הברית. המשקלות והספים הם שיקול דעת, ולא נבדקו מול נתוני עבר.",
  "Confidence is how complete the data is, not the chance the investment works. Carrier share uses the operating airline, so regional partners hide some concentration.":
    "רמת הוודאות מודדת את שלמות הנתונים, לא את הסיכוי שההשקעה תצליח. נתח החברות מחושב לפי החברה המפעילה, ולכן שותפות אזוריות מסתירות חלק מהריכוזיות.",
  "Plain arithmetic on numbers already in the question or the tool results. Not a forecast.":
    "חשבון פשוט על מספרים שכבר מופיעים בשאלה או בתוצאות הכלים. לא תחזית.",
};

const HE: Labels = {
  assumptions: "הנחות ומגבלות",
  flags: {
    cap_binds: "הגיע לתקרה החוקית",
    cap_near: "קרוב לתקרה חוקית, או תקרת שערים",
    slot_controlled: "טיסות מוגבלות בסלוטים",
    airside_delay: "עיכובים בצד האווירי",
    airside_event: "עיכובים מאירוע זמני",
    recent_project: "קיבולת נוספה לאחרונה",
    short_runway: "מסלול קצר",
    curfew: "הגבלת טיסות לילה",
    carrier_concentration: "חברת תעופה דומיננטית",
    seasonal: "שיא עונתי",
    cargo_hub: "מרכז מטען",
    small_base: "שדה קטן מאוד",
  },
  flagWhy: {
    cap_binds: "התנועה ב-95% או יותר מהתקרה החוקית",
    cap_near: "התנועה ב-85-95% מהתקרה החוקית, או שכל השערים שמתיר החוק בשימוש",
    slot_controlled: "מספר הטיסות מוגבל בסלוטים",
    airside_delay: "עיכובי הנחיתות מצביעים על המסלולים ולא על הטרמינל (12 החודשים האחרונים)",
    airside_event: "עיכובי הנחיתות עוברים את סף הצד האווירי רק בגלל אירוע זמני בתקופה (דגל בלבד)",
    recent_project: "קיבולת נוספה לאחרונה",
    short_runway: "המסלול הארוך ביותר קצר מ-6,000 רגל",
    curfew: "הגבלת טיסות לילה",
    carrier_concentration: "לחברת תעופה אחת יותר מ-60% מהמושבים (דגל בלבד: כבר נכלל ברכיב תמהיל החברות)",
    seasonal: "חודש השיא הוא 2x מחודש ממוצע",
    cargo_hub: "מטען הוא יותר מ-40% מההמראות (דגל בלבד)",
    small_base: "פחות מ-50,000 נוסעים עולים (דגל בלבד)",
  },
  readAloud: "הקראה",
  conversation: "שיחה",
  yourQuestion: "השאלה שלך",
  placeholder: "שאלו על שדות תעופה בארה״ב",
  examplesLabel: "שאלות לדוגמה",
  speak: "לחצו או החזיקו כדי לדבר",
  stopListening: "מאזין. לחצו כדי לעצור",
  listening: "מאזין...",
  voiceMode: "מצב קולי",
  voiceModeMore: "הקראת התשובה אחרי שאלה שנאמרה בקול",
  stop: "עצירה",
  askBtn: "שאל",
  speechLang: "שפת דיבור",
  footNote:
    "נתונים ציבוריים בלבד. הגישה מוגבלת, והשאלות והתשובות נרשמות יחד עם כתובת האימייל שאיתה נכנסתם. שמע הקול נשלח לשירות הדיבור של Chrome.",
  footLink: "איך נבדק",
  stopReading: "עצור הקראה",
  terminal: "אותה תשובה משורת הפקודה:",
  details: "מודל ויומן ריצה",
  sources: "מקורות",
  dataThrough: "נתונים עד",
  model: "מודל",
  tokens: "טוקנים",
  agent: "הסוכן",
  answeredBy: "המודל שכתב את התשובה",
  backup: "גיבוי",
  dataOnly: "בלי מודל",
  copy: "העתקה",
  copied: "הועתק",
  attempts: "ניסיונות מודל",
  toolsCalled: "כלים שהופעלו",
  rawTrace: "יומן ריצה גולמי",
  steps: "צעדים",

  analysing: "מנתח נתונים",
  thinkingNote: (seconds) => `הסוכן שולף את נתוני שדות התעופה ואז כותב את התשובה. מגבלת הזמן היא ${seconds} שניות.`,
  errorTitle: "לא ניתן היה לענות על השאלה",
  tryAgain: "נסו שוב",

  na: "אין נתון",
  hubs: { L: "שדות מרכזיים גדולים", M: "שדות מרכזיים בינוניים", S: "שדות מרכזיים קטנים", N: "שדות שאינם מרכזיים" },
  classNote: (n, national, size) =>
    `${n === 1 ? "שדה אחד" : `${n} שדות`}, ${national ? `דירוג ארצי בתוך הקטגוריה${size ? ` (מתוך ${size})` : ""}` : "דירוג בתוך הקטגוריה"}`,
  rankOf: (rank, size) => `${rank} מתוך ${size} בקטגוריית הגודל, בדירוג ארצי`,
  rankTitle: (national) => (national ? "דירוג ארצי בתוך קטגוריית הגודל" : "דירוג בתוך קטגוריית הגודל, בטבלה זו"),
  colAirport: "שדה תעופה",
  colScore: "ציון",
  colVerdict: "הערכה",
  colRange: "טווח",
  colConfidence: "רמת ודאות",
  colAdded: "תוספת נוסעים עולים",
  colFlags: "דגלים",
  tileRanked: "שדות תעופה שדורגו",
  tileStrong: "מועמדים חזקים",
  tileAdded: "תוספת נוסעים עולים עד 2035, מועמדים חזקים",
  scrollHint: "גללו הצידה לתוספת הנוסעים ולדגלים",
  showBreakdown: "איך מחושב הציון",
  verdict: (rule, text) => (rule && HE_VERDICTS[rule]) || text,

  groups: {
    strong: "מועמד חזק",
    watch: "רשימת מעקב",
    low: "עדיפות נמוכה",
    airside: "מגבלה בצד האווירי",
    law: "תקרה, הגבלת טיסות לילה או סלוטים",
    other: "לא כעת או לא דורג",
  },
  mapTitle: "מפת שדות התעופה בארצות הברית",
  mapDesc:
    "כל נקודה היא שדה תעופה: הצבע לפי ההערכה והגודל לפי תוספת הנוסעים העולים עד 2035. הרשימות והטבלאות שלצד המפה מציגות את אותם שדות.",
  score: "ציון",
  dotSize: "גודל הנקודה: תוספת נוסעים עולים עד 2035",
  groupHelp: {
    strong: "ציון 65 ומעלה, והמגבלות מורידות ממנו 15% לכל היותר. כדאי לבדוק אותם קודם.",
    watch: "ציון 50 עד 64, או ציון גבוה יותר שמגבלה מעכבת. שווה מעקב.",
    low: "ציון מתחת ל-50: שדות אחרים בגודל שלו נראים טוב יותר.",
    airside: "צוואר הבקבוק הוא המסלולים ותנועת המטוסים, לא הטרמינל. טרמינל גדול יותר לא יוסיף טיסות.",
    law: "תקרה חוקית, איסור טיסות בלילה או חלוקת סלוטים מגבילים את הטיסות, אז טרמינל גדול יותר לא יוסיף נוסעים.",
    other: "נפתחה קיבולת חדשה לאחרונה, מגבלה אחרת מעכבת כרגע, או שאין מספיק נתונים לציון.",
  },
  dotSizeHelp: "נקודה גדולה יותר פירושה יותר נוסעים עולים נוספים עד 2035, לפי תחזית ה-FAA.",
  offMap: "לא על המפה הזו:",
  mapPane: "מפת שדות התעופה",
  nationalView: "תצוגה ארצית",
  viewAll: "כל ארצות הברית",
  versus: "מול",
  mapHistory: "תצוגות המפה של התשובות",
  showOnMap: "הצגה במפה",
  onMap: "מוצג במפה",
  askAbout: (iata) => `שאלו על ${iata}`,
  addToQuestion: "הוספה לשאלה",
  compareWith: "השוואה עם…",
  comparePick: (iata) => `עכשיו בחרו שדה תעופה נוסף במפה כדי להשוות עם ${iata}. לחיצה נוספת מבטלת.`,
  legendTitle: "הערכה",
  hideMap: "הסתרת המפה",
  showMap: "הצגת המפה",
  answerReady: (view) => `התשובה מוכנה. המפה מציגה את ${view}.`,
  answerReadyPlain: "התשובה מוכנה.",
  adjustWeights: "שינוי משקלות",
  weightsChanged: "שונו",
  errRate: "יותר מדי שאלות כרגע",
  errNetwork: "אין חיבור לשרת",
  errTimeout: "התשובה התעכבה יותר מדי",
  errAuth: "ייתכן שאינכם מחוברים",
  reload: "טעינה מחדש של הדף",
  dataModeTitle: "אף מודל לא ענה: אלה שורות הנתונים",
  dataModeNote: "המספרים מגיעים ישירות מהכלים, בלי ניסוח של מודל. שאלו שוב בעוד רגע כדי לקבל תשובה מלאה.",
  mapViews: "תצוגות המפה",
  chipLower48: "היבשת",
  chipAlaska: "אלסקה",
  chipHawaii: "הוואי",
  chipPuertoRico: "פוארטו ריקו",
  viewLower48: "הצגת ארה״ב היבשתית (48 המדינות הרצופות)",
  viewAlaska: "הצגת אלסקה",
  viewHawaii: "הצגת הוואי",
  viewPuertoRico: "הצגת פוארטו ריקו ואיי הבתולה של ארצות הברית",
  mapZoomIn: "התקרבות",
  mapZoomOut: "התרחקות",

  weightsLegend: "משקלות הציון",
  sortNote: (by) => `מסודר לפי ${by}, כפי שביקשתם. # הוא מקום הציון בקטגוריית הגודל, ולכן המשקלות משנים את # ואת ההערכה, לא את הסדר.`,
  sortNames: {
    growth2019: "צמיחת הנוסעים העולים מאז 2019",
    enplanements: "מספר הנוסעים העולים",
    addedEnplanements: "תוספת הנוסעים העולים עד 2035",
  },
  sortedByScore: "מסודר לפי הציון.",
  sortByScore: "סידור לפי ציון",
  weights: { growth: "צמיחה", pressure: "עומס על הטרמינל", scale: "היקף", mix: "תמהיל חברות תעופה", size: "מקדם גודל" },
  weightDefault: (pct) => `ברירת מחדל ${pct}%`,
  weightAsked: (asked, pct) => `מהשאלה שלכם: ${asked}% (ברירת מחדל ${pct}%)`,
  weightsFoot: "הדירוג מחושב מחדש בדפדפן, באותו קוד שבו משתמשים השרת ושורת הפקודה, בלי קריאה למודל. המשקלות מנורמלים ל-100%.",
  weightsUnusable: "צמיחה, עומס, היקף ותמהיל כולם 0, ולכן נעשה שימוש במשקלות ההתחלתיים.",
  reset: "איפוס",
  rankingTerminal: "אותו דירוג משורת הפקודה:",

  breakdownFor: (iata) => `פירוט הציון של ${iata}`,
  notRanked: "לא דורג",
  range: "טווח",
  close: "סגירה",
  confidenceLine: (pct) => `רמת ודאות ${pct}% (שלמות הנתונים בלבד). הערכה:`,
  baseCaption: "ציון בסיס = ממוצע משוקלל של ציוני המשנה",
  headPart: "רכיב",
  headInputs: "קלטים: ערך, אחוזון בין שדות תעופה באותו גודל",
  headSub: "ציון משנה",
  headWeight: "משקל",
  headContribution: "תרומה",
  inputs: {
    cagr19: "צמיחת נוסעים עולים מאז 2019 (לשנה)",
    cagr2y: "צמיחת נוסעים עולים, שנתיים אחרונות (לשנה)",
    tafCagr: "תחזית הצמיחה של ה-FAA עד 2035 (לשנה)",
    loadFactor: "מקדם תפוסה",
    upgauge: "מושבים לטיסה לעומת 2019 (שינוי)",
    peakRatio: "נוסעים עולים בשנה / חודש השיא",
    enpl: "נוסעים עולים 2025",
    topShare: "נתח המושבים של חברת התעופה הגדולה",
  },
  percentile: (n) => `אחוזון ${n}`,
  missing: "חסר",
  inverted: "(הפוך: נתח גבוה מקבל ציון נמוך)",
  sizeJudgement: (hub) => `שיקול דעת לפי קטגוריית גודל ${hub}, לא נתון (לא נכלל ברמת הוודאות)`,
  leftOut: "לא נכלל",
  baseTotal: "בסיס (סכום התרומות)",
  multiplierLine: (m, score) => `מכפיל ${m}: ציון = בסיס × מכפיל = ${score}`,
  noFlags: "אין דגלים: מקדם 1.",
  factor: "מקדם",
  reportedFact: "(עובדה מדווחת שלא אומתה: מוצגת, אך אינה משנה את הציון)",
  whyInsufficient: (conf, min) => `רמת ודאות ${conf}% נמוכה מ-${min}%: לא דורג`,
  whyLaw: (m, limit) => `הדגלים החוקיים לבדם מוכפלים ל-${limit} או פחות (המכפיל עם כל הדגלים: ${m}): המגבלה החוקית קובעת את ההערכה`,
  whyConstraint: (m, limit) => `המכפיל ${m} נמוך מ-${limit}: המגבלות קובעות את ההערכה`,
  whyStrong: (score, min, m, minM) => `הציון ${score} הוא לפחות ${min} והמכפיל ${m} הוא לפחות ${minM}`,
  whyDampened: (score, min, m, minM) => `הציון ${score} הוא לפחות ${min}, אך המכפיל ${m} נמוך מ-${minM}, ולכן אינו מסווג כמועמד חזק`,
  whyWatch: (score, from, to) => `הציון ${score} הוא בטווח ${from}-${to}`,
  whyLow: (score, under) => `הציון ${score} נמוך מ-${under}`,
};

/**
 * The assumption lines come from the tools, in English. In a Hebrew answer the fixed lines above are shown in Hebrew,
 * and `note` says that the rest are in English. English needs neither.
 */
export const assumptionsIn = (lang: Lang): { note: string; lines: Record<string, string> } | undefined =>
  lang === "he" ? { note: "(חלק מהערות הנתונים מופיעות באנגלית)", lines: HE_ASSUMPTIONS } : undefined;

/** The labels of a language. Both objects are constants, so the same language always gives the same object: safe as a memo or effect dependency. */
export const labelsFor = (lang: Lang): Labels => (lang === "he" ? HE : EN);
/** The text direction of a language: Hebrew is right-to-left, English left-to-right. */
export const dirFor = (lang: Lang): "rtl" | "ltr" => (lang === "he" ? "rtl" : "ltr");
