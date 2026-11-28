import { RULES } from "./system.js";

// npm run prompts:print  ->  prompts/README.md (the rules table, written from the code so it cannot drift).
const cell = (s: string) => s.replaceAll("|", "\\|");
console.log(
  [
    "# System prompt rules",
    "",
    "| Rule | Text | Why | Eval |",
    "|---|---|---|---|",
    ...RULES.map((r) => `| ${r.id} | ${cell(r.text)} | ${cell(r.why)} | ${r.eval} |`),
  ].join("\n"),
);
