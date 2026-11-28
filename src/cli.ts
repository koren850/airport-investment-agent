import { createInterface } from "node:readline/promises";
import { makeProvider } from "./config.js";
import { createAirportAgent } from "./agent/index.js";

// Terminal chat with the airport agent. Tool calls are printed so you can see the loop.
const provider = makeProvider();
const { agent } = createAirportAgent(provider);
const session = agent.createSession();
const rl = createInterface({ input: process.stdin, output: process.stdout });
console.log(`Airport agent (${provider.name}). Try: "Tell me about SFO". Ctrl+C to exit.\n`);

while (true) {
  const msg = (await rl.question("you> ")).trim();
  if (!msg) continue;
  const r = await session.handle(msg);
  for (const c of r.toolCalls) console.log(`  [tool] ${c.name} -> ${c.outcome}`);
  console.log(`agent> ${r.reply}`);
  console.log(`  (${r.steps} model calls, ${r.latencyMs} ms, ${r.usage.inputTokens + r.usage.outputTokens} tokens${r.stoppedBy ? ", STOPPED: " + r.stoppedBy : ""})\n`);
}
