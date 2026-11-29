// Entry point of the Node CLI (npm run airport): reads the command line, opens the SQLite file and runs one command.

import { errorMessage } from "../core/errorMessage.js";
import { join } from "node:path";
import { airportTools, makeProviders } from "../core/index.js";
import { createInterface } from "node:readline";
import { readArgs, USAGE } from "./args.js";
import { askCommand } from "./commands/ask.js";
import { chatCommand } from "./commands/chat.js";
import { scoreCommand } from "./commands/score.js";
import { toolCommand } from "./commands/tool.js";
import { withFault } from "./fault.js";
import { nodeStore } from "./nodeStore.js";

// The Node command line. src/core never reads the environment or the disk; entry points (src/cli, evals, scripts, etl) do.
const cli = readArgs(process.argv.slice(2));
if (cli.kind === "help") {
  console.log(USAGE);
  process.exit(0);
}
if (cli.kind === "bad") {
  console.error(`${cli.message}\n\n${USAGE}`);
  process.exit(2); // 2 = usage error, 1 = runtime failure
}
const { positionals, values } = cli;
const [command, ...args] = positionals;
const data = nodeStore(process.env.SERVING_PATH ?? join(import.meta.dirname, "../../data/serving.sqlite"));
const tools = airportTools();

/** The model chain of --model (or MODEL_CHAIN), built only for the commands that call a model. FAULT injects a failure for the fallback drill. */
const providers = () =>
  withFault(makeProviders({ ...process.env, MODEL_CHAIN: values.model ?? process.env.MODEL_CHAIN }), process.env.FAULT);

try {
  if (command === "ask" && args[0]) {
    await askCommand({ providers: providers(), tools, data }, args.join(" "), values.trace ?? false, values.json ?? false);
  } else if (command === "chat") {
    const rl = createInterface({ input: process.stdin, output: process.stderr, prompt: "> " });
    await chatCommand({ providers: providers(), tools, data }, rl, values.trace ?? false, {
      reply: console.log,
      info: console.error,
      ready: process.stdin.isTTY ? () => rl.prompt() : undefined,
    });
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
