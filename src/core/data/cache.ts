import type { DataStore, Row } from "./store.js";

// Static tables (the metrics, the source lists) do not change between deploys, so each isolate reads them once.
// Module level on purpose: it outlives a request. The key holds the store's version (the deploy's commit), the name and the SQL.
const cache = new Map<string, unknown[]>();

/** store.all(sql), remembered for as long as this isolate lives. Only finished reads are kept: a failed read is simply tried again. */
export async function cachedAll<T = Row>(store: DataStore, key: string, sql: string, params: unknown[] = []): Promise<T[]> {
  const id = `${store.version ?? "local"}:${key}:${sql}`;
  const hit = cache.get(id);
  if (hit) return hit as T[];
  const rows = await store.all<T>(sql, params);
  cache.set(id, rows);
  return rows;
}
