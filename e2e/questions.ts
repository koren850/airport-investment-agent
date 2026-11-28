// The questions the mock /api/ask knows (e2e/fixtures.ts builds their answers). The first four are the example cards of the landing page.
export const QUESTIONS = {
  ranking: "Which airports in New England are strong candidates for terminal expansion?",
  delays: "Compare LA and Santa Ana airport congestion levels.",
  routes: "What is the percentage of long haul flights out of Anchorage airport?",
  unmet: "What is the unmet flight demand in SFO airport and why?",
  hebrew: "אילו שדות תעופה בניו אינגלנד הם מועמדים חזקים להרחבת טרמינל?",
} as const;
