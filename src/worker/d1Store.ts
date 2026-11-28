import type { DataStore } from "../core/index.js";

// DataStore over a D1 binding: same SQL text as the CLI, run by Cloudflare instead of a local file.
export function d1Store(db: D1Database): DataStore {
  return {
    async all<T>(sql: string, params: unknown[] = []) {
      const { results } = await db.prepare(sql).bind(...params).all();
      return results as T[];
    },
  };
}
