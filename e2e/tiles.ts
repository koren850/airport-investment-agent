import type { Page } from "@playwright/test";
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// The live map's tiles, kept on disk. The first run fetches each file from OpenFreeMap once and keeps it in e2e/.tiles; every run
// after that answers from there, so the tests neither wait for the network nor fail with it. A file that cannot be fetched is
// answered as an empty tile: the map still draws its land colour and the airports, which come from the page itself.

const DIR = join(import.meta.dirname, ".tiles");
const CORS = { "access-control-allow-origin": "*" };
const typeOf = (url: string) => (/\.pbf(\?|$)/.test(url) ? "application/x-protobuf" : "application/json");

export async function tilesFromDisk(page: Page) {
  mkdirSync(DIR, { recursive: true });
  await page.route("https://tiles.openfreemap.org/**", async (route) => {
    const url = route.request().url();
    const file = join(DIR, createHash("sha1").update(url).digest("hex"));
    if (existsSync(file)) return route.fulfill({ status: 200, body: readFileSync(file), contentType: typeOf(url), headers: CORS });
    try {
      const res = await route.fetch({ timeout: 8000 });
      const body = await res.body();
      if (res.ok()) writeFileSync(file, body);
      return await route.fulfill({ status: res.status(), body, contentType: typeOf(url), headers: CORS });
    } catch {
      return route.fulfill({ status: 204, headers: CORS }).catch(() => {}); // the page may be gone by now
    }
  });
}
