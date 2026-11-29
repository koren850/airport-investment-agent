// The Node side of DataStore (src/core/data/store.ts): used by the CLI, the evals and the tests. The Worker's is src/worker/d1Store.ts.

import { DatabaseSync } from "node:sqlite";
import type { DataStore } from "../core/data/store.js";

// DataStore over a SQLite file with Node's built-in driver. Read-only: the agent can never write.
export function nodeStore(path: string): DataStore {
  const db = new DatabaseSync(path, { readOnly: true });
  return {
    version: path,
    async all<T>(sql: string, params: unknown[] = []) {
      return db.prepare(sql).all(...(params as never[])) as T[];
    },
  };
}
