import { LlmError, type LlmProvider } from "../core/llm/provider.js";

// FAULT=<provider>:<status> makes that provider fail every call, to demo the fallback chain: FAULT=gemini:429.
// Read only by the CLI. The Worker never looks at it, so there is no public "break the model" switch.
const KINDS: Record<string, "rate_limit" | "server"> = { "429": "rate_limit", "500": "server" };

export function withFault(providers: LlmProvider[], fault: string | undefined): LlmProvider[] {
  const [target, status = ""] = (fault ?? "").split(":");
  const kind = KINDS[status];
  if (!target || !kind) return providers;
  return providers.map((p) =>
    p.name !== target ? p : { name: p.name, model: p.model, complete: async () => { throw new LlmError(kind, `injected fault ${status}`, Number(status)); } },
  );
}
