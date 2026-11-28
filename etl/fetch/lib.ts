// Shared helpers for the one-time data ETL.
// - Downloads go to data/raw/ and are skipped if the file is already there (idempotent).
// - Everything ends up in data/snapshot.sqlite (built-in node:sqlite, no native dep).
// - Every source writes one row to source_meta: url, downloaded_at, data_through, rows, sha256.
// - Generic User-Agent, no personal info (some FAA/BTS hosts 403 the default fetch UA).

import { createHash } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, renameSync, statSync } from "node:fs";
import { writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";

export const UA = "Mozilla/5.0 (compatible; airport-agent/0.1)";
const APP_DIR = join(dirname(fileURLToPath(import.meta.url)), "../..");
export const RAW_DIR = join(APP_DIR, "data/raw");
const DB_PATH = join(APP_DIR, "data/snapshot.sqlite");
mkdirSync(RAW_DIR, { recursive: true });

export function log(...a: unknown[]) {
  console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
}

/** Download url -> data/raw/<name>, unless it already exists. Writes .part first so a killed run never leaves a half file. */
export async function download(url: string, name: string, init: RequestInit = {}): Promise<string> {
  const dest = join(RAW_DIR, name);
  if (existsSync(dest) && statSync(dest).size > 0) {
    log(`skip (have) ${name}`);
    return dest;
  }
  log(`GET ${url}`);
  const res = await fetch(url, { ...init, headers: { "user-agent": UA, ...(init.headers ?? {}) } });
  if (!res.ok) throw new Error(`${res.status} ${res.statusText} for ${url}`);
  const buf = Buffer.from(await res.arrayBuffer());
  await writeFile(dest + ".part", buf);
  renameSync(dest + ".part", dest);
  log(`saved ${name} (${(buf.length / 1e6).toFixed(1)} MB)`);
  return dest;
}

export async function getText(url: string): Promise<string> {
  const res = await fetch(url, { headers: { "user-agent": UA } });
  if (!res.ok) throw new Error(`${res.status} for ${url}`);
  return res.text();
}

export function sha256File(path: string): Promise<string> {
  return new Promise((ok, fail) => {
    const h = createHash("sha256");
    createReadStream(path)
      .on("data", (d) => h.update(d))
      .on("end", () => ok(h.digest("hex")))
      .on("error", fail);
  });
}

export function openDb(): DatabaseSync {
  mkdirSync(dirname(DB_PATH), { recursive: true });
  const db = new DatabaseSync(DB_PATH, { timeout: 120_000 }); // several fetch scripts may run at once
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS source_meta (
      source TEXT PRIMARY KEY, url TEXT, downloaded_at TEXT, data_through TEXT, rows INTEGER, sha256 TEXT, note TEXT)`);
  return db;
}

export function recordSource(
  db: DatabaseSync,
  m: { source: string; url: string; dataThrough: string; rows: number; sha256?: string; note?: string },
) {
  db.prepare(`INSERT OR REPLACE INTO source_meta VALUES (?,?,?,?,?,?,?)`).run(
    m.source,
    m.url,
    new Date().toISOString(),
    m.dataThrough,
    m.rows,
    m.sha256 ?? null,
    m.note ?? null,
  );
}

/** Run fn inside one transaction (much faster bulk inserts). */
export function tx<T>(db: DatabaseSync, fn: () => T): T {
  db.exec("BEGIN");
  try {
    const r = fn();
    db.exec("COMMIT");
    return r;
  } catch (e) {
    db.exec("ROLLBACK");
    throw e;
  }
}

/** Stream the CSV lines of the first .csv inside a zip (uses the system `unzip`, avoids extracting 276 MB to disk). */
export async function* zipCsvLines(zipPath: string): AsyncGenerator<string> {
  const p = spawn("unzip", ["-p", zipPath, "*.csv"], { stdio: ["ignore", "pipe", "inherit"] });
  const rl = createInterface({ input: p.stdout, crlfDelay: Infinity });
  for await (const line of rl) yield line;
}

/** Minimal CSV line splitter (handles quoted fields with commas; BTS files have no embedded newlines). */
export function splitCsv(line: string): string[] {
  const out: string[] = [];
  let cur = "",
    q = false;
  for (let i = 0; i < line.length; i++) {
    const c = line[i];
    if (q) {
      if (c === '"') {
        if (line[i + 1] === '"') {
          cur += '"';
          i++;
        } else q = false;
      } else cur += c;
    } else if (c === '"') q = true;
    else if (c === ",") {
      out.push(cur);
      cur = "";
    } else cur += c;
  }
  out.push(cur);
  return out;
}

export const num = (s: string | undefined) => (s == null || s === "" ? 0 : Number(s));
