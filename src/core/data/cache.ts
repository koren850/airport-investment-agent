import type { DataStore, Row } from "./store.js";

// Static tables (the metrics, the source lists) do not change between deploys, so each isolate reads them once.
// Module level on purpose: it outlives a request, and the key holds the table and the store's version (the deploy's commit).
const cache = new Map<string, Promise<unknown[]>>();

/** store.all(sql), remembered under `key` for as long as this isolate lives. A failed read is not remembered. */
export function cachedAll<T = Row>(store: DataStore, key: string, sql: string, params: unknown[] = []): Promise<T[]> {
  const id = `${store.version ?? "local"}:${key}`;
  let rows = cache.get(id);
  if (!rows) {
    rows = store.all(sql, params);
    cache.set(id, rows);
    rows.catch(() => cache.delete(id));
  }
  return rows as Promise<T[]>;
}
