// The only door from the core to the data. Node reads SQLite from a file, the Worker reads D1; both fit this shape.
export type SqlRow = Record<string, unknown>;

export interface DataStore {
  all<T = SqlRow>(sql: string, params?: unknown[]): Promise<T[]>;
  version?: string; // which data this is (the Worker uses the deploy's commit); part of the cache key for static tables
}
