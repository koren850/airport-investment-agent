import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// The core runs in Node and in a Cloudflare Worker, so it may not touch either one directly.
const root = join(import.meta.dirname, "../..");
const BANNED = [/from\s+["']node:/, /import\(\s*["']node:/, /require\(\s*["']node:/, /\bprocess\./];

function tsFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true, recursive: true })
    .filter((f) => f.isFile() && f.name.endsWith(".ts"))
    .map((f) => join(f.parentPath, f.name));
}

describe("runtime-neutral core", () => {
  const files = [...tsFiles(join(root, "src/core")), ...tsFiles(join(root, "prompts")), join(root, "src/limits.ts")];

  it("finds the core files (the test is not checking nothing)", () => {
    expect(files.length).toBeGreaterThan(10);
  });

  for (const file of files) {
    it(`${file.slice(root.length + 1)} has no node: import and no process.`, () => {
      const text = readFileSync(file, "utf8");
      for (const re of BANNED) expect(text, String(re)).not.toMatch(re);
    });
  }
});
