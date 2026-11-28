#!/bin/sh
# Dump data/serving.sqlite as SQL for `wrangler d1 execute --file` (D1 rejects BEGIN/COMMIT/PRAGMA in an import).
# usage: dump-sql.sh            -> data/serving.sql (all tables)
#        dump-sql.sh <table>    -> data/<table>.sql (one table)
# Output: DROP TABLE IF EXISTS, CREATE TABLE, batched multi-row INSERTs (<= 100 rows and <= 80 KB per
# statement, under D1's 100 KB statement limit), then CREATE INDEX. No transaction, no PRAGMA.
set -eu
DB=data/serving.sqlite
[ -f "$DB" ] || { echo "missing $DB: run npm run data:serve" >&2; exit 1; }
if [ -n "${1:-}" ]; then OUT="data/$1.sql"; else OUT=data/serving.sql; fi
node --no-warnings --input-type=module - "$DB" "$OUT" "${1:-}" <<'JS'
import { DatabaseSync } from "node:sqlite";
import { writeFileSync } from "node:fs";
const [, , dbPath, out, only] = process.argv;
const db = new DatabaseSync(dbPath, { readOnly: true });
const q = (s) => "'" + s.replaceAll("'", "''") + "'";
const lit = (v) => (v === null ? "NULL" : typeof v === "number" ? (Number.isFinite(v) ? String(v) : "NULL")
  : typeof v === "bigint" ? v.toString() : q(String(v)));
const tables = db.prepare("SELECT name, sql FROM sqlite_master WHERE type='table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all()
  .filter((t) => !only || t.name === only);
if (!tables.length) { console.error(`no such table: ${only}`); process.exit(1); }
const lines = [];
for (const t of tables) {
  lines.push(`DROP TABLE IF EXISTS "${t.name}";`, t.sql + ";");
  const cols = db.prepare(`PRAGMA table_info("${t.name}")`).all().map((c) => `"${c.name}"`).join(",");
  const head = `INSERT INTO "${t.name}" (${cols}) VALUES\n`;
  let batch = [], size = 0;
  const flush = () => { if (batch.length) lines.push(head + batch.join(",\n") + ";"); batch = []; size = 0; };
  for (const r of db.prepare(`SELECT * FROM "${t.name}"`).iterate()) {
    const row = "(" + Object.values(r).map(lit).join(",") + ")";
    if (batch.length >= 100 || size + row.length > 80000) flush();
    batch.push(row); size += row.length + 2;
  }
  flush();
  for (const i of db.prepare("SELECT sql FROM sqlite_master WHERE type='index' AND tbl_name=? AND sql IS NOT NULL ORDER BY name").all(t.name))
    lines.push(i.sql + ";");
}
writeFileSync(out, lines.join("\n") + "\n");
JS
wc -l "$OUT"
