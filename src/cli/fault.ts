import { LlmError, type LlmProvider } from "../core/llm/provider.js";

// FAULT=<provider>:<status> makes that provider fail every call, to demo the fallback chain: FAULT=gemini:429.
// FAULT=<provider>:<model>:<status> fails one model only (a and c are both "gemini"): FAULT=gemini:gemini-3.8-flash:429.
// Read only by the CLI. The Worker never looks at it, so there is no public "break the model" switch.
const KINDS: Record<string, "rate_limit" | "server"> = { "429": "rate_limit", "500": "server" };

export function withFault(providers: LlmProvider[], fault: string | undefined): LlmProvider[] {
  const at = (fault ?? "").lastIndexOf(":"); // the status is after the last colon; a model id never has one
  const target = (fault ?? "").slice(0, Math.max(at, 0));
  const status = (fault ?? "").slice(at + 1);
  const kind = KINDS[status];
  if (!target || !kind) return providers;
  return providers.map((p) =>
    p.name !== target && `${p.name}:${p.model}` !== target
      ? p
      : {
          name: p.name,
          model: p.model,
          complete: async () => {
            throw new LlmError(kind, `injected fault ${status}`, Number(status));
          },
        },
  );
}
