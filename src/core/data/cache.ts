// A cache for reads of static tables, one per isolate.

import type { DataStore, SqlRow } from "./store.js";

// Static tables (the metrics, the source lists) do not change between deploys, so each isolate reads them once.
// Module level on purpose: it outlives a request. The key holds the store's version (the deploy's commit), the name, the SQL and the parameters.
const cache = new Map<string, Promise<unknown[]>>();

/** store.all(sql), remembered for as long as this isolate lives. The promise is kept, so two requests at the same time share one read; a failed read is removed and tried again. */
export function cachedAll<T = SqlRow>(store: DataStore, key: string, sql: string, params: unknown[] = []): Promise<T[]> {
  const id = `${store.version ?? "local"}:${key}:${sql}:${JSON.stringify(params)}`;
  let rows = cache.get(id);
  if (!rows) {
    rows = store.all(sql, params);
    cache.set(id, rows);
    rows.catch(() => cache.delete(id));
  }
  return rows as Promise<T[]>;
}
