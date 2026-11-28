import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { columnIndex, saveWhole, splitCsv, zipCsvLines } from "../../etl/fetch/lib.js";

const dir = mkdtempSync(join(tmpdir(), "etl-lib-"));
const linesOf = async (zip: string) => {
  const out: string[] = [];
  for await (const line of zipCsvLines(zip)) out.push(line);
  return out;
};

describe("columnIndex", () => {
  it("finds each wanted column once, wherever it is in the header", () => {
    expect(columnIndex(["Year", "Origin", "Dest"], ["Dest", "Origin"] as const, "f")).toEqual({ Dest: 2, Origin: 1 });
  });
  it("refuses a file that lacks a column, naming the file and the column", () => {
    expect(() => columnIndex(["Origin"], ["Origin", "NASDelay", "TaxiOut"] as const, "otp_2026_09")).toThrow(
      "otp_2026_09: column(s) not in the header: NASDelay, TaxiOut",
    );
  });
});

describe("splitCsv", () => {
  it("keeps a comma inside quotes and reads a doubled quote as one", () => {
    expect(splitCsv('BOS,"Boston, MA","say ""hi""",')).toEqual(["BOS", "Boston, MA", 'say "hi"', ""]);
  });
});

describe("saveWhole", () => {
  it("leaves the file under its real name and no .part file", async () => {
    const dest = join(dir, "x.bin");
    await saveWhole(dest, Buffer.from("abc"));
    expect([readFileSync(dest, "utf8"), existsSync(dest + ".part")]).toEqual(["abc", false]);
  });
});

// needs the system zip and unzip, like the fetch scripts themselves
const haveZip = spawnSync("zip", ["-v"]).status === 0 && spawnSync("unzip", ["-v"]).status === 0;
describe.skipIf(!haveZip)("zipCsvLines", () => {
  it("streams the lines of the csv inside a zip, without a byte-order mark", async () => {
    writeFileSync(join(dir, "a.csv"), "﻿Origin,Dest\nBOS,SFO\n");
    spawnSync("zip", ["-j", join(dir, "a.zip"), join(dir, "a.csv")]);
    expect(await linesOf(join(dir, "a.zip"))).toEqual(["Origin,Dest", "BOS,SFO"]);
  });
  it("throws when unzip fails: a damaged zip is an error, not an empty or short file", async () => {
    writeFileSync(join(dir, "bad.zip"), "this is not a zip file");
    await expect(linesOf(join(dir, "bad.zip"))).rejects.toThrow(/unzip .*bad\.zip: exit code/);
    await expect(linesOf(join(dir, "missing.zip"))).rejects.toThrow(/exit code/);
  });
});
