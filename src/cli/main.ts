import { errorMessage } from "../core/errorMessage.js";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { airportTools, makeProviders } from "../core/index.js";
import { createInterface } from "node:readline";
import { askCommand } from "./commands/ask.js";
import { chatCommand } from "./commands/chat.js";
import { scoreCommand } from "./commands/score.js";
import { toolCommand } from "./commands/tool.js";
import { withFault } from "./fault.js";
import { nodeStore } from "./nodeStore.js";

// The Node command line. src/core never reads the environment or the disk; entry points (src/cli, evals, scripts, etl) do.
const USAGE = `usage:
  npm run airport -- ask "<question>" [--model mock|a|b|c|a,b] [--trace]
  npm run airport -- chat [--model mock|a|b|c|a,b] [--trace]   (a conversation; /exit to quit)
  npm run airport -- score [--region new-england | --state CA | --airports SNA,BOS] [--min-hub S] [--sort score|enplanements|addedEnplanements] [--weights growth=0.4,pressure=0.2,scale=0.15,mix=0.15,size=0.1]
  npm run airport -- tool <name> '<json input>'`;

const { positionals, values } = parseArgs({ allowPositionals: true, options: { model: { type: "string" }, trace: { type: "boolean" }, region: { type: "string" }, state: { type: "string" }, airports: { type: "string" }, "min-hub": { type: "string" }, sort: { type: "string" }, weights: { type: "string" } } });
const [command, ...args] = positionals;
const data = nodeStore(process.env.SERVING_PATH ?? join(import.meta.dirname, "../../data/serving.sqlite"));
const tools = airportTools();

try {
  if (command === "ask" && args[0]) {
    const providers = withFault(makeProviders({ ...process.env, MODEL_CHAIN: values.model ?? process.env.MODEL_CHAIN }), process.env.FAULT);
    await askCommand({ providers, tools, data }, args.join(" "), values.trace ?? false);
  } else if (command === "chat") {
    const providers = withFault(makeProviders({ ...process.env, MODEL_CHAIN: values.model ?? process.env.MODEL_CHAIN }), process.env.FAULT);
    const rl = createInterface({ input: process.stdin, output: process.stderr, prompt: "> " });
    await chatCommand({ providers, tools, data }, rl, values.trace ?? false, { reply: console.log, info: console.error, ready: process.stdin.isTTY ? () => rl.prompt() : undefined });
    rl.close();
  } else if (command === "score") {
    await scoreCommand(tools, data, values);
  } else if (command === "tool" && args[0] && args[1]) {
    await toolCommand(tools, data, args[0], args[1]);
  } else {
    console.error(USAGE);
    process.exitCode = 2;
  }
} catch (err) {
  console.error(errorMessage(err));
  process.exitCode = 1;
}
