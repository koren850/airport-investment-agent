import { expect, type Page, test } from "@playwright/test";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { composer, direction, focusWalk, layout, map, type MapMode, TAP_MAX_WIDTH } from "./checks.js";
import { QUESTIONS } from "./questions.js";

// Every screen of the page, in every engine, at every width, light and dark. A test collects everything that is wrong with its
// screen and fails once, with the list; a failing screen is saved as a picture in e2e/shots (and the landing page always is).

const SHOTS = join(import.meta.dirname, "shots");
mkdirSync(SHOTS, { recursive: true });

const WIDTHS: [width: number, height: number][] = [
  [320, 568],
  [375, 667],
  [390, 844],
  [768, 1024],
  [1024, 768],
  [1280, 800],
  [1440, 900],
  [1920, 1080],
];
const SCHEMES = ["light", "dark"] as const;
type Scheme = (typeof SCHEMES)[number];

const SCREENS = [
  "landing-live",
  "landing-svg",
  "progress",
  "answer-ranking",
  "answer-sfo",
  "answer-he",
  "evals",
  "answer-delays",
  "answer-routes",
] as const;
type Screen = (typeof SCREENS)[number];
/** The two extra answers (LAX/SNA delays, ANC routes) run at one phone and one desktop width, in light; the rest run everywhere. */
const runs = (screen: Screen, width: number, scheme: Scheme) =>
  (screen !== "answer-delays" && screen !== "answer-routes") || (scheme === "light" && (width === 390 || width === 1440));

/** Which map a screen asks for. The live map fetches tiles from OpenFreeMap, so only part of the matrix asks for it; the rest pins the SVG map. */
const mapFor = (screen: Screen, scheme: Scheme): MapMode =>
  screen === "landing-live" || screen === "answer-sfo" || (scheme === "light" && screen !== "landing-svg") ? "live" : "svg";

const ASK: Partial<Record<Screen, string>> = {
  "answer-ranking": QUESTIONS.ranking,
  "answer-sfo": QUESTIONS.unmet,
  "answer-he": QUESTIONS.hebrew,
  "answer-delays": QUESTIONS.delays,
  "answer-routes": QUESTIONS.routes,
};

/** Console errors, page errors and Content-Security-Policy violations, from the first byte on. */
async function watch(page: Page): Promise<string[]> {
  const seen: string[] = [];
  page.on("console", (m) => m.type() === "error" && seen.push(`console error: ${m.text().slice(0, 300)}`));
  page.on("pageerror", (e) => seen.push(`page error: ${e.message.slice(0, 300)}`));
  await page.exposeFunction("__csp", (line: string) => void seen.push(`CSP violation: ${line}`));
  await page.addInitScript(() =>
    document.addEventListener("securitypolicyviolation", (e) =>
      (window as unknown as { __csp: (l: string) => void }).__csp(`${e.violatedDirective} blocked ${e.blockedURI || "inline"}`),
    ),
  );
  return seen;
}

interface Run {
  width: number;
  scheme: Scheme;
  screen: Screen;
  touch: boolean;
}

async function check(page: Page, project: string, { width, scheme, screen, touch }: Run) {
  const seen = await watch(page);
  const issues: string[] = [];
  await page.emulateMedia({ colorScheme: scheme });
  const mode = mapFor(screen, scheme);
  const tiles: string[] = [];
  page.on("request", (r) => r.url().includes("openfreemap") && tiles.push(r.url()));
  if (screen === "progress") await page.context().addCookies([{ name: "e2e", value: "hold", url: test.info().project.use.baseURL! }]);
  await page.goto(`/${mode === "svg" ? "?map=svg" : ""}${screen === "evals" ? "#/evals" : ""}`);
  let mapGot = "none";
  const phone = width <= TAP_MAX_WIDTH;

  if (screen === "evals") {
    await expect(page.locator("table.data-table").first()).toBeVisible();
  } else {
    await expect(page.locator(".overview .top-row").first()).toBeVisible(); // the landing page is complete
    await expect(page.locator(".user-chip")).toBeVisible();
  }

  if (screen === "landing-live" || screen === "landing-svg") {
    const m = await map(page, page.locator(".welcome"), mode);
    mapGot = m.got;
    issues.push(...m.issues);
    if (mode === "svg" && tiles.length) issues.push(`?map=svg fetched ${tiles.length} tile request(s)`);
    await page.evaluate(() => window.scrollTo(0, 0));
    issues.push(...(await composer(page, { keyboard: phone || touch, touch })));
    await page.evaluate(() => window.scrollTo(0, 0));
    if (screen === "landing-live" && scheme === "light") await page.screenshot({ path: join(SHOTS, `landing-${project}-${width}.png`) });
  }

  if (screen === "progress") {
    // English in light, Hebrew in dark: both languages get both a phone and a desktop width in every engine.
    const lang = scheme === "dark" ? "he" : "en";
    const box = page.locator("#question");
    await box.fill(lang === "he" ? QUESTIONS.hebrew : QUESTIONS.ranking);
    if (lang === "he" && (await box.evaluate((el) => getComputedStyle(el).direction)) !== "rtl")
      issues.push("direction: a Hebrew question in the box is not rtl");
    await box.press("Enter");
    await expect(page.locator(".thinking-steps li")).toHaveCount(3);
    await expect(page.locator(".thinking-steps li").last()).toHaveAttribute("aria-current", "step");
    if (await page.locator(".ask-btn").isEnabled()) issues.push("progress: the send button is not disabled while the agent works");
    if ((await box.inputValue()) !== "") issues.push("progress: the sent question is still in the box");
    await page.waitForTimeout(500); // the scroll to the question
    issues.push(...(await direction(page, lang, ".thinking")));
  }

  const question = ASK[screen];
  if (question) {
    const lang = screen === "answer-he" ? "he" : "en";
    // Three ways in: an example card, the box with Enter, the box with the send button.
    if (screen === "answer-sfo" || screen === "answer-delays" || screen === "answer-routes") {
      const card = page.locator(".example", { hasText: question });
      if (touch) await card.tap();
      else await card.click();
    } else {
      await page.locator("#question").fill(question);
      if (screen === "answer-he") await page.locator("#question").press("Enter");
      else if (touch) await page.locator(".ask-btn").tap();
      else await page.locator(".ask-btn").click();
    }
    const answer = page.locator(".answer");
    await expect(answer).toBeVisible();
    await expect(page.locator(".bubble-q")).toHaveText(question);
    await page.waitForTimeout(600); // the scroll to the answer
    const m = await map(page, answer, mode);
    mapGot = m.got;
    issues.push(...m.issues);
    // Open what is folded away, so its tables are measured too: one airport's breakdown, and the trace.
    if (screen === "answer-ranking" || screen === "answer-he") {
      await expect(page.locator(".hub-table tbody tr.row")).toHaveCount(16);
      await page.locator(".hub-table .link-btn").first().click();
      await expect(page.locator(".breakdown")).toBeVisible();
    } else {
      await expect(page.locator(".hub-table")).toHaveCount(0);
      await expect(answer.locator(".locator")).toBeVisible();
    }
    await answer.locator("details.trace > summary").click();
    await expect(answer.locator("details.trace pre")).toBeVisible();
    issues.push(...(await direction(page, lang, ".answer")));
    // A follow-up can be typed with the answer on screen.
    await page.locator("#question").fill("What if growth weighs 40%?");
    if ((await page.locator("#question").inputValue()) !== "What if growth weighs 40%?")
      issues.push("composer: no follow-up can be typed after an answer");
    if (!(await page.locator("#question").evaluate((el) => el.getBoundingClientRect().bottom <= innerHeight + 1)))
      issues.push("composer: the question box is off screen after an answer");
    await page.locator("#question").fill("");
  }

  issues.push(...(await layout(page, { tap: phone })));
  // The same again at the far end of the page (the footer, the last table).
  await page.evaluate(() => window.scrollTo(0, document.documentElement.scrollHeight));
  await page.waitForTimeout(100);
  issues.push(...(await layout(page, { tap: phone })));
  issues.push(...seen);

  const all = [...new Set(issues)];
  appendFileSync(
    join(SHOTS, "runs.ndjson"),
    JSON.stringify({ project, width, scheme, screen, asked: mode, map: mapGot, issues: all }) + "\n",
  );
  if (all.length)
    await page.screenshot({ path: join(SHOTS, `fail-${project}-${width}-${scheme}-${screen}.png`), fullPage: true }).catch(() => {});
  expect(all, all.join("\n")).toEqual([]);
}

for (const [width, height] of WIDTHS)
  for (const scheme of SCHEMES)
    for (const screen of SCREENS) {
      if (!runs(screen, width, scheme)) continue;
      test(`${screen} at ${width} ${scheme} @desktop`, async ({ page }, info) => {
        await page.setViewportSize({ width, height });
        await check(page, info.project.name, { width, scheme, screen, touch: false });
      });
    }

for (const scheme of SCHEMES)
  for (const screen of SCREENS) {
    if (!runs(screen, 390, scheme)) continue;
    test(`${screen} ${scheme} @device`, async ({ page }, info) => {
      await check(page, info.project.name, { width: page.viewportSize()!.width, scheme, screen, touch: true });
    });
  }

// The Tab key, from the top of the page to its end. Safari moves between links and buttons with Option+Tab; so does WebKit here.
for (const [width, height, scheme, where] of [
  [375, 667, "light", "landing"],
  [1280, 800, "dark", "landing"],
  [375, 667, "dark", "answer"],
  [1280, 800, "light", "answer"],
  [1280, 800, "light", "evals"],
] as const)
  test(`focus is visible on every Tab stop: ${where} at ${width} ${scheme} @desktop`, async ({ page, browserName }, info) => {
    const seen = await watch(page);
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(where === "evals" ? "/#/evals" : width === 375 ? "/?map=svg" : "/");
    if (where === "evals") await expect(page.locator("table.data-table").first()).toBeVisible();
    else await expect(page.locator(".overview .top-row").first()).toBeVisible();
    if (where === "answer") {
      await page.locator(".example", { hasText: QUESTIONS.ranking }).click();
      await expect(page.locator(".hub-table tbody tr.row")).toHaveCount(16);
      await page.waitForTimeout(600);
    }
    if (width !== 375 && where !== "evals")
      await page
        .locator(".map-cover.is-shown")
        .waitFor({ timeout: 9000 })
        .catch(() => {});
    const walk = await focusWalk(page, browserName === "webkit" ? "Alt+Tab" : "Tab", where === "evals" ? 20 : 90);
    const issues = [...walk.issues, ...seen];
    appendFileSync(
      join(SHOTS, "runs.ndjson"),
      JSON.stringify({ project: info.project.name, width, scheme, screen: `focus-${where}`, stops: walk.stops.length, issues }) + "\n",
    );
    if (issues.length)
      await page.screenshot({ path: join(SHOTS, `fail-${info.project.name}-${width}-${scheme}-focus-${where}.png`) }).catch(() => {});
    expect(issues, issues.join("\n")).toEqual([]);
  });
