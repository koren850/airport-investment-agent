// Two helpers for scripts that are started directly with Node (evals/, scripts/).

import { pathToFileURL } from "node:url";

/** True when the module at `moduleUrl` (pass import.meta.url) is the script Node was started with, not one imported by a test or another script. */
export const isEntryScript = (moduleUrl: string): boolean => !!process.argv[1] && moduleUrl === pathToFileURL(process.argv[1]).href;

/** Today's date in UTC, "2026-11-28": the same clock as the timestamps inside a results file, whatever the machine's time zone. */
export const utcDate = (now = new Date()): string => now.toISOString().slice(0, 10);
