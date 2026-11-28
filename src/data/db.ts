// Read-only access to the local data snapshot (data/snapshot.sqlite, built by scripts/fetch/*).
// If the snapshot is missing (fresh clone, CI), tools fall back to data/fixtures/*.json so tests still run.
// Tables (see README "Data"): airport, runway, enplanements_cy, taf_enplanements, taf_operations, taf_airport,
//   t100_airport_month, t100_route_year, t100_carrier_year, otp_airport_month, source_meta.

import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

export const DATA_DIR = join(dirname(fileURLToPath(import.meta.url)), "../../data");
const DB_FILE = process.env.SNAPSHOT_PATH ?? join(DATA_DIR, "snapshot.sqlite");

let db: DatabaseSync | null | undefined;

/** The snapshot DB, or null when it hasn't been built (use fixtures then). */
export function snapshot(): DatabaseSync | null {
  if (db === undefined) db = process.env.NO_SNAPSHOT || !existsSync(DB_FILE) ? null : new DatabaseSync(DB_FILE, { readOnly: true });
  return db;
}

export function fixture<T>(name: string): T {
  return JSON.parse(readFileSync(join(DATA_DIR, "fixtures", name), "utf8")) as T;
}

export interface SourceMetaRow {
  source: string;
  url: string;
  downloaded_at: string;
  data_through: string;
  rows: number;
  note: string | null;
}

export function sourceMeta(source: string): SourceMetaRow | undefined {
  return snapshot()?.prepare("SELECT * FROM source_meta WHERE source = ?").get(source) as SourceMetaRow | undefined;
}
