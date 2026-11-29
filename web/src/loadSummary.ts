// Loads the published test results for the "How it was tested" page (Evals.tsx). The fetch function is an argument, so it runs without a network too.
import type { EvalSummary } from "../../evals/summaryTypes.js";

/** The message for "no results yet". Evals.tsx compares against it to show a calm note instead of an error. */
export const MISSING = "No test results have been published yet. They appear here after `npm run evals:publish`.";

/** Reads /evals/summary.json. A missing file is a 404 on the site, but a dev server or a proxy may answer with an HTML page (status 200), so check the type, not only the status. */
export async function loadSummary(fetchFn: typeof fetch = fetch): Promise<EvalSummary> {
  const r = await fetchFn("/evals/summary.json");
  if (!r.ok || !(r.headers.get("content-type") ?? "").includes("json")) throw new Error(MISSING);
  try {
    return (await r.json()) as EvalSummary;
  } catch {
    throw new Error("The test results file is not valid JSON.");
  }
}
