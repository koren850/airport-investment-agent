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

/** The User-Agent every ETL request sends. Generic on purpose: it holds no personal details, and some hosts refuse the default one. */
export const UA = "Mozilla/5.0 (compatible; airport-agent/0.1)";
const APP_DIR = join(dirname(fileURLToPath(import.meta.url)), "../..");
/** Where downloaded files are kept (data/raw). The folder is created when this module is imported. */
export const RAW_DIR = join(APP_DIR, "data/raw");
const DB_PATH = join(APP_DIR, "data/snapshot.sqlite");
mkdirSync(RAW_DIR, { recursive: true });

/** console.log with the UTC time (HH:MM:SS) in front, so a long fetch shows where the time went. */
export function log(...a: unknown[]) {
  console.log(`[${new Date().toISOString().slice(11, 19)}]`, ...a);
}

/** Write a downloaded file as <dest>.part, then rename it: a killed run never leaves a half file under the real name. */
export async function saveWhole(dest: string, content: Buffer): Promise<void> {
  await writeFile(dest + ".part", content);
  renameSync(dest + ".part", dest);
}

/** Download url -> data/raw/<name>, unless it already exists. */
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
  await saveWhole(dest, buf);
  log(`saved ${name} (${(buf.length / 1e6).toFixed(1)} MB)`);
  return dest;
}

/** The body of a page as text, for scraping links. Nothing is saved; throws on a status that is not 2xx. */
export async function getText(url: string): Promise<string> {
  const res = await fetch(url, { headers: { "user-agent": UA } });
  if (!res.ok) throw new Error(`${res.status} for ${url}`);
  return res.text();
}

/** The SHA-256 of a file as hex, read as a stream so a large zip is never held in memory. The fetch scripts store it in source_meta. */
export function sha256File(path: string): Promise<string> {
  return new Promise((ok, fail) => {
    const h = createHash("sha256");
    createReadStream(path)
      .on("data", (d) => h.update(d))
      .on("end", () => ok(h.digest("hex")))
      .on("error", fail);
  });
}

/**
 * Opens data/snapshot.sqlite in WAL mode and makes sure the source_meta table exists.
 * A locked database is waited on for up to 120 s, because several fetch scripts may write at once.
 */
export function openDb(): DatabaseSync {
  mkdirSync(dirname(DB_PATH), { recursive: true });
  const db = new DatabaseSync(DB_PATH, { timeout: 120_000 }); // several fetch scripts may run at once
  db.exec(`PRAGMA journal_mode=WAL;
    CREATE TABLE IF NOT EXISTS source_meta (
      source TEXT PRIMARY KEY, url TEXT, downloaded_at TEXT, data_through TEXT, rows INTEGER, sha256 TEXT, note TEXT)`);
  return db;
}

/**
 * Writes the source_meta row of one source, replacing an older one, stamped with the current time.
 * This row is how a table is traced back to a URL and a date, and how t100.ts and otp.ts know a file is already loaded.
 */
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

/**
 * Stream the CSV lines of the first .csv inside a zip (uses the system `unzip`, avoids extracting 276 MB to disk).
 * Throws after the last line when unzip did not exit cleanly: a damaged zip must not pass as a short file.
 */
export async function* zipCsvLines(zipPath: string): AsyncGenerator<string> {
  const unzip = spawn("unzip", ["-p", zipPath, "*.csv"], { stdio: ["ignore", "pipe", "inherit"] });
  // resolves with what went wrong, or undefined; it never rejects, so it is safe to await only after the lines are read
  const failure = new Promise<string | undefined>((done) => {
    unzip.on("error", (e) => done(e.message));
    unzip.on("close", (code) => done(code === 0 ? undefined : `exit code ${code}`));
  });
  const lines = createInterface({ input: unzip.stdout, crlfDelay: Infinity });
  let first = true;
  for await (const line of lines) {
    yield first ? line.replace(/^\uFEFF/, "") : line; // a byte-order mark would hide the first column's name
    first = false;
  }
  const why = await failure;
  if (why) throw new Error(`unzip ${zipPath}: ${why}`);
}

/**
 * Where each wanted column is in a CSV header row, checked once: a column the file does not have is an error here,
 * not an empty string in every row.
 */
export function columnIndex<K extends string>(header: string[], wanted: readonly K[], file: string): Record<K, number> {
  const missing = wanted.filter((k) => !header.includes(k));
  if (missing.length) throw new Error(`${file}: column(s) not in the header: ${missing.join(", ")}`);
  return Object.fromEntries(wanted.map((k) => [k, header.indexOf(k)])) as Record<K, number>;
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

/** A CSV cell as a number. An empty or missing cell is 0. */
export const num = (s: string | undefined) => (s == null || s === "" ? 0 : Number(s));
