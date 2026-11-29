// Prints the page of prompt rules (prompts/README.md) from RULES. It has no exports: running it writes the page to stdout.
import { HEBREW_TERMS, RULES } from "./system.js";

// npm run prompts:print  ->  prompts/README.md (the rules, written from the code so they cannot drift).
console.log(
  [
    "# System prompt rules",
    "",
    "Each rule is one line and a few bullets (what the model reads), then why it exists and the eval case that fails without it.",
    ...RULES.flatMap((r) => ["", `## ${r.id}. ${r.rule}`, "", ...r.bullets.map((b) => `- ${b}`), "", `Why: ${r.why} Eval: \`${r.eval}\`.`]),
    "",
    "## Hebrew questions only",
    "",
    `One more line is added when the question is in Hebrew, so English questions do not pay for it: ${HEBREW_TERMS}`,
  ].join("\n"),
);
