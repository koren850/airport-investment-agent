import type { ToolDef } from "../../core/agent/tools.js";
import { AuditLog, type DataStore } from "../../core/index.js";

/** airport tool <name> '<json>': run one tool by hand, the same way the agent would, and print its JSON. */
export async function toolCommand(tools: ToolDef[], data: DataStore, name: string, json: string): Promise<void> {
  const tool = tools.find((t) => t.name === name);
  if (!tool) throw new Error(`unknown tool "${name}". Tools: ${tools.map((t) => t.name).join(", ")}`);
  const input = tool.schema.parse(JSON.parse(json));
  console.log(JSON.stringify(await tool.run(input, { data, audit: new AuditLog() }), null, 2));
}
