// The only door from the core to the data. Node reads SQLite from a file, the Worker reads D1; both fit this shape.
/** One row of a query result, by column name. */
export type SqlRow = Record<string, unknown>;

/**
 * Read access to the serving database. `all` runs one SQL statement with positional parameters and returns every row.
 * There is no method that writes.
 */
export interface DataStore {
  all<T = SqlRow>(sql: string, params?: unknown[]): Promise<T[]>;
  version?: string; // which data this is (the Worker uses the deploy's commit); part of the cache key for static tables
}
