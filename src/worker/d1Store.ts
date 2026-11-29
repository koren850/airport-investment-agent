// The Worker's side of DataStore (src/core/data/store.ts). The CLI's is src/cli/nodeStore.ts.

import type { DataStore } from "../core/index.js";

/** DataStore over a D1 binding: same SQL text as the CLI, run by Cloudflare instead of a local file. `queries` counts the D1 reads of this store. */
export function d1Store(db: D1Database, version: string): DataStore & { queries: number } {
  const store = {
    queries: 0,
    version,
    async all<T>(sql: string, params: unknown[] = []) {
      store.queries++;
      const { results } = await db
        .prepare(sql)
        .bind(...params)
        .all();
      return results as T[];
    },
  };
  return store;
}
