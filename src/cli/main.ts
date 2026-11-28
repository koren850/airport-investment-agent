import { join } from "node:path";
import { parseArgs } from "node:util";
import { airportTools, buildSystemPrompt, makeProviders } from "../core/index.js";
import { askCommand } from "./commands/ask.js";
import { scoreCommand } from "./commands/score.js";
import { toolCommand } from "./commands/tool.js";
import { withFault } from "./fault.js";
import { nodeStore } from "./nodeStore.js";

// The Node command line. Only src/cli and the eval runner read the environment or the disk; src/core never does.
const USAGE = `usage:
  npm run airport -- ask "<question>" [--model mock|a|b|a,b] [--trace]
  npm run airport -- score [--region new-england | --state CA | --airports SNA,BOS] [--min-hub S] [--sort score|enplanements|addedEnplanements] [--weights growth=0.4,pressure=0.2,scale=0.15,mix=0.15,size=0.1]
  npm run airport -- tool <name> '<json input>'`;

const { positionals, values } = parseArgs({ allowPositionals: true, options: { model: { type: "string" }, trace: { type: "boolean" }, region: { type: "string" }, state: { type: "string" }, airports: { type: "string" }, "min-hub": { type: "string" }, sort: { type: "string" }, weights: { type: "string" } } });
const [command, ...args] = positionals;
const data = nodeStore(process.env.SERVING_PATH ?? join(import.meta.dirname, "../../data/serving.sqlite"));
const tools = airportTools();

try {
  if (command === "ask" && args[0]) {
    const providers = withFault(makeProviders({ ...process.env, MODEL_CHAIN: values.model ?? process.env.MODEL_CHAIN }), process.env.FAULT);
    await askCommand({ providers, tools, data, system: buildSystemPrompt() }, args.join(" "), values.trace ?? false);
  } else if (command === "score") {
    await scoreCommand(tools, data, values);
  } else if (command === "tool" && args[0] && args[1]) {
    await toolCommand(tools, data, args[0], args[1]);
  } else {
    console.error(USAGE);
    process.exitCode = 2;
  }
} catch (err) {
  console.error(err instanceof Error ? err.message : err);
  process.exitCode = 1;
}
