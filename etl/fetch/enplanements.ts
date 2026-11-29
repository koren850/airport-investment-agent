// FAA Commercial Service Enplanements, the files of CY2019-CY2025 -> table enplanements_cy, which holds CY2018-CY2025
// (the CY2019 file's prior-year column gives CY2018).
// Links are scraped (the URL pattern changes every year): CY2025 on the main page, CY19/CY20 as direct
// xlsx links on previous_years, CY21-CY24 on their own sub-pages.
// Each file has "CY xx Enplanements" (its year) and the prior year; the file's own year wins (from_file = 1).
// Columns kept: locid, year, enplanements, hub (L/M/S/N, only from the file's own year), state, city, name.
// Unit caveat: enplanements = revenue passenger boardings (FAA ACAIS), NOT T-100 segment passengers.

import XLSX from "xlsx";
import { readFileSync } from "node:fs";
import { download, getText, log, openDb, recordSource, sha256File, tx } from "./lib.js";

const SITE = "https://www.faa.gov";
const P = `${SITE}/airports/planning_capacity/passenger_allcargo_stats/passenger`;
const xlsxLinks = (html: string) => [...html.matchAll(/href="([^"]*commercial[^"]*enplanements[^"]*\.xlsx)"/gi)].map((m) => m[1]!);

const links = new Map<number, string>(); // year -> absolute url
// Keeps the first link found for each year from 2019 on, as an absolute URL. The year is read from the link (cy25, cy-2025).
const add = (href: string) => {
  const m = href.match(/cy-?(20)?(\d{2})/i);
  if (!m) return;
  const year = 2000 + Number(m[2]);
  if (year >= 2019 && !links.has(year)) links.set(year, href.startsWith("http") ? href : SITE + href);
};
xlsxLinks(await getText(P)).forEach(add);
const prev = await getText(`${P}/previous_years`);
xlsxLinks(prev).forEach(add);
for (const sub of new Set([...prev.matchAll(/href="([^"]*cy2\d_commercial_service_enplanements)"/g)].map((m) => m[1]!))) {
  xlsxLinks(await getText(SITE + sub)).forEach(add);
}
log(`enplanement files: ${[...links.keys()].sort().join(", ")}`);

const db = openDb();
db.exec(`CREATE TABLE IF NOT EXISTS enplanements_cy (locid TEXT, year INT, enplanements INT, hub TEXT, state TEXT, city TEXT,
  name TEXT, from_file INT, PRIMARY KEY (locid, year))`);

for (const [year, url] of [...links].sort((a, b) => a[0] - b[0])) {
  const path = await download(url, `faa_enplanements_cy${year}.xlsx`);
  const wb = XLSX.read(readFileSync(path));
  const rows = XLSX.utils.sheet_to_json<unknown[]>(wb.Sheets[wb.SheetNames[0]!]!, { header: 1, raw: true });
  const hi = rows.findIndex((r) => r.some((c) => String(c).trim().toLowerCase() === "locid"));
  if (hi < 0) throw new Error(`no header in ${path}`);
  const h = rows[hi]!.map((c) =>
    String(c ?? "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase(),
  );
  const col = (re: RegExp) => h.findIndex((x) => re.test(x));
  const yy = String(year).slice(2);
  const cLoc = col(/^locid$/),
    cHub = col(/^hub/),
    cSt = col(/^st$/),
    cCity = col(/^city/),
    cName = col(/airport name/);
  const cCur = col(new RegExp(`cy ?(20)?${yy} enplanements`));
  const cPrev = col(new RegExp(`cy ?(20)?${String(year - 1).slice(2)} enplanements`));
  if (cLoc < 0 || cCur < 0) throw new Error(`columns not found in ${path}: ${h.join("|")}`);
  let n = 0;
  tx(db, () => {
    const own = db.prepare("INSERT OR REPLACE INTO enplanements_cy VALUES (?,?,?,?,?,?,?,1)");
    const prior = db.prepare("INSERT OR IGNORE INTO enplanements_cy VALUES (?,?,?,NULL,?,?,?,0)");
    for (const r of rows.slice(hi + 1)) {
      const loc = String(r[cLoc] ?? "").trim();
      const v = Number(r[cCur]);
      if (!/^[A-Z0-9]{3,4}$/.test(loc) || !Number.isFinite(v)) continue;
      const meta = [String(r[cSt] ?? "").trim(), String(r[cCity] ?? "").trim(), String(r[cName] ?? "").trim()] as const;
      own.run(loc, year, Math.round(v), cHub >= 0 ? String(r[cHub] ?? "").trim() || null : null, ...meta);
      if (cPrev >= 0 && Number.isFinite(Number(r[cPrev]))) prior.run(loc, year - 1, Math.round(Number(r[cPrev])), ...meta);
      n++;
    }
    recordSource(db, {
      source: `faa_enplanements_cy${year}`,
      url,
      dataThrough: `${year}-12`,
      rows: n,
      note: "FAA ACAIS commercial service enplanements (CY, boardings)",
    });
  });
  db.prepare("UPDATE source_meta SET sha256=? WHERE source=?").run(await sha256File(path), `faa_enplanements_cy${year}`);
  log(`CY${year}: ${n} airports`);
}
