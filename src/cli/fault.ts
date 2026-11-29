// Fault injection for the CLI and the fallback drill: wraps a provider so that its calls fail on purpose.

import { LlmError, type LlmProvider } from "../core/llm/provider.js";

// FAULT=<provider>:<status> makes that provider fail every call, to demo the fallback chain: FAULT=gemini:429.
// FAULT=<provider>:<model>:<status> fails one model only (a and c are both "gemini"): FAULT=gemini:gemini-3.8-flash:429.
// <status>x<n> fails only the first n calls, so a retry can be seen to work: FAULT=gemini:gemini-3.8-flash:500x1.
// Read only by the CLI and the fallback drill (evals/drill.ts). The Worker never looks at it, so there is no public "break the model" switch.
const KINDS: Record<string, "rate_limit" | "server"> = { "429": "rate_limit", "500": "server" };

/**
 * The chain with the provider (or the one model) named in `fault` wrapped so that it throws that failure before calling the model.
 * Every other provider is returned as it is. With no `fault`, or one that cannot be read (only 429 and 500 are known), nothing changes.
 */
export function withFault(providers: LlmProvider[], fault: string | undefined): LlmProvider[] {
  const at = (fault ?? "").lastIndexOf(":"); // the status is after the last colon; a model id never has one
  const target = (fault ?? "").slice(0, Math.max(at, 0));
  const [, status = "", times] = /^(\d{3})(?:x(\d+))?$/.exec((fault ?? "").slice(at + 1)) ?? [];
  const kind = KINDS[status];
  if (!target || !kind) return providers;
  return providers.map((p) => {
    if (p.name !== target && `${p.name}:${p.model}` !== target) return p;
    let left = times === undefined ? Infinity : Number(times); // calls that still fail
    return {
      name: p.name,
      model: p.model,
      complete: async (req) => {
        if (left-- > 0) throw new LlmError(kind, `injected fault ${status}`, Number(status));
        return p.complete(req);
      },
    };
  });
}
