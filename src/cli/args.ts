import { parseArgs } from "node:util";
import { SORT_NAMES } from "../core/tools/airportTools.js";

export const USAGE = `usage:
  npm run airport -- ask "<question>" [--model mock|a|b|c|a,b] [--trace] [--json]   (--json: the reply and the full tool results as one JSON object)
  npm run airport -- chat [--model mock|a|b|c|a,b] [--trace]   (a conversation; /exit to quit)
  npm run airport -- score [--region new-england | --state CA | --airports SNA,BOS] [--min-hub S] [--sort ${SORT_NAMES.join("|")}] [--weights growth=0.4,pressure=0.2,scale=0.15,mix=0.15,size=0.1]
  npm run airport -- tool <name> '<json input>'
  npm run airport -- --help`;

const OPTIONS = {
  model: { type: "string" },
  trace: { type: "boolean" },
  json: { type: "boolean" },
  region: { type: "string" },
  state: { type: "string" },
  airports: { type: "string" },
  "min-hub": { type: "string" },
  sort: { type: "string" },
  weights: { type: "string" },
  help: { type: "boolean", short: "h" },
} as const;

function parse(argv: string[]) {
  return parseArgs({ args: argv, allowPositionals: true, options: OPTIONS });
}
type Parsed = ReturnType<typeof parse>;

export type CliArgs =
  { kind: "run"; positionals: string[]; values: Parsed["values"] } | { kind: "help" } | { kind: "bad"; message: string };

// Reads the command line without throwing: --help / -h asks for the usage text, and a flag parseArgs rejects
// (unknown, or a missing value) becomes "bad" with its message, so the caller prints the usage and not a stack trace.
export function readArgs(argv: string[]): CliArgs {
  try {
    const { positionals, values } = parse(argv);
    return values.help ? { kind: "help" } : { kind: "run", positionals, values };
  } catch (err) {
    const code = (err as { code?: unknown }).code;
    if (typeof code === "string" && code.startsWith("ERR_PARSE_ARGS_")) return { kind: "bad", message: (err as Error).message };
    throw err;
  }
}
