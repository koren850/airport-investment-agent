import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// Before a run: the list of what each screen found (e2e/shots/runs.ndjson) starts empty, so it holds this run only.
export default function setup() {
  const shots = join(import.meta.dirname, "shots");
  mkdirSync(shots, { recursive: true });
  writeFileSync(join(shots, "runs.ndjson"), "");
}
