// The "tool" command: runs one agent tool by hand, to check a tool without a model.

import { z } from "zod";
import type { ToolDef } from "../../core/agent/tools.js";
import type { DataStore } from "../../core/index.js";

/** airport tool <name> '<json>': run one tool by hand, the same way the agent would, and print its JSON. */
export async function toolCommand(tools: ToolDef[], data: DataStore, name: string, json: string): Promise<void> {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`unknown tool "${name}". Tools: ${tools.map((t) => t.name).join(", ")}`);
  const parsed = tool.schema.safeParse(JSON.parse(json));
  if (!parsed.success) throw new Error(`Invalid input for ${name}:\n${z.prettifyError(parsed.error)}`);
  const input = parsed.data;
  console.log(JSON.stringify(await tool.run(input, { data }), null, 2));
}
