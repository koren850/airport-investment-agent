import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { LlmProvider, LlmSession, ToolCall, ToolResult, Usage } from "../llm/provider.js";
import { AuditLog } from "./audit.js";
import { toSpec, ToolError, type SessionState, type ToolContext, type ToolDef } from "./tools.js";

// The agent loop: user message -> model -> (tool calls -> results)* -> answer.
// Kept from the starter: zod validation of every tool input, parallel tool calls, step limit, audit trace.
// TODO Saturday (research/03 §5): onEvent callback for SSE, number guard + one retry, lastContext.

export interface AgentConfig {
  system: string;
  tools: ToolDef[];
  maxSteps?: number; // max model calls per user message (stops runaway loops)
}

export interface AgentReply {
  reply: string;
  steps: number;
  toolCalls: { name: string; outcome: string }[];
  usage: Usage;
  stoppedBy?: "step_limit" | "refused";
  latencyMs: number;
}

const STEP_LIMIT_REPLY = "I could not finish this analysis within the step limit. Please narrow the question (fewer airports or one metric).";
const EMPTY_REPLY = "I don't have an answer for that.";

export class Agent {
  readonly audit = new AuditLog();
  private tools: Map<string, ToolDef>;

  constructor(private provider: LlmProvider, private config: AgentConfig) {
    this.tools = new Map(config.tools.map((t) => [t.name, t]));
  }

  createSession(sessionId: string = randomUUID()): AgentSession {
    const llm = this.provider.startSession({
      system: this.config.system,
      tools: [...this.tools.values()].map(toSpec),
    });
    return new AgentSession(llm, this.tools, this.audit, this.config.maxSteps ?? 8, { sessionId, userTurn: 0 });
  }
}

export class AgentSession {
  constructor(
    private llm: LlmSession,
    private tools: Map<string, ToolDef>,
    private audit: AuditLog,
    private maxSteps: number,
    readonly state: SessionState,
  ) {}

  /** One user message in, one agent reply out. Runs the tool loop in between. */
  async handle(userText: string): Promise<AgentReply> {
    const started = Date.now();
    this.state.userTurn++;
    const usage: Usage = { inputTokens: 0, outputTokens: 0 };
    const calls: AgentReply["toolCalls"] = [];

    let turn = await this.llm.sendUser(userText);
    let steps = 1;
    add(usage, turn.usage);

    while (turn.stop === "tool_calls") {
      if (steps >= this.maxSteps) return this.result(STEP_LIMIT_REPLY, steps, calls, usage, started, "step_limit");
      // Independent tool calls run in parallel; results go back together.
      const results = await Promise.all(turn.toolCalls.map((c) => this.execute(c, calls)));
      turn = await this.llm.sendToolResults(results);
      steps++;
      add(usage, turn.usage);
    }

    if (turn.stop === "refused") return this.result(EMPTY_REPLY, steps, calls, usage, started, "refused");
    return this.result(turn.text.trim() || EMPTY_REPLY, steps, calls, usage, started);
  }

  private async execute(call: ToolCall, calls: AgentReply["toolCalls"]): Promise<ToolResult> {
    const t0 = Date.now();
    const ctx: ToolContext = { state: this.state, audit: this.audit };
    const log = (outcome: "ok" | "error", detail?: string) => {
      this.audit.add({ sessionId: this.state.sessionId, tool: call.name, input: call.input, outcome, detail, ms: Date.now() - t0 });
      calls.push({ name: call.name, outcome });
    };

    const tool = this.tools.get(call.name);
    if (!tool) {
      log("error", "unknown tool");
      return { id: call.id, output: `Unknown tool: ${call.name}`, isError: true };
    }

    // Validate the model's input against the schema (model output is untrusted).
    const parsed = tool.schema.safeParse(call.input);
    if (!parsed.success) {
      log("error", "invalid input");
      return { id: call.id, output: `Invalid input: ${z.prettifyError(parsed.error)}`, isError: true };
    }

    try {
      const out = await tool.run(parsed.data, ctx);
      log("ok");
      return { id: call.id, output: JSON.stringify(out) };
    } catch (err) {
      const msg = err instanceof ToolError ? err.message : "internal error";
      log("error", err instanceof Error ? err.message : String(err));
      return { id: call.id, output: `Error: ${msg}`, isError: true };
    }
  }

  private result(reply: string, steps: number, toolCalls: AgentReply["toolCalls"], usage: Usage, started: number, stoppedBy?: AgentReply["stoppedBy"]): AgentReply {
    return { reply, steps, toolCalls, usage, stoppedBy, latencyMs: Date.now() - started };
  }
}

function add(total: Usage, u: Usage) {
  total.inputTokens += u.inputTokens;
  total.outputTokens += u.outputTokens;
}
