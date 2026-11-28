import type { EvalSummary } from "../../evals/summaryTypes.js";

export const MISSING = "No test results have been published yet. They appear here after `npm run evals:publish`.";

/** Reads /evals/summary.json. A missing file is answered with index.html (the SPA fallback, status 200), so check the type, not only the status. */
export async function loadSummary(fetchFn: typeof fetch = fetch): Promise<EvalSummary> {
  const r = await fetchFn("/evals/summary.json");
  if (!r.ok || !(r.headers.get("content-type") ?? "").includes("json")) throw new Error(MISSING);
  try {
    return (await r.json()) as EvalSummary;
  } catch {
    throw new Error("The test results file is not valid JSON.");
  }
}
