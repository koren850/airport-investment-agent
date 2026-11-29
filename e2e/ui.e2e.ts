import { expect, type Page, test } from "@playwright/test";
import { appendFileSync, mkdirSync } from "node:fs";
import { join } from "node:path";
import { composer, direction, focusWalk, layout, map, type MapMode, TAP_MAX_WIDTH } from "./checks.js";
import { QUESTIONS } from "./questions.js";
import { tilesFromDisk } from "./tiles.js";

// Every screen of the page, in every engine, at every width, light and dark. A test collects everything that is wrong with its
// screen and fails once, with the list; a failing screen is saved as a picture in e2e/shots (and the landing page always is).

const SHOTS = join(import.meta.dirname, "shots");
mkdirSync(SHOTS, { recursive: true });

const WIDTHS: [width: number, height: number][] = [
  [320, 568],
  [375, 667],
  [390, 844],
  [768, 1024],
  [900, 1200], // between a tablet's edge and the side-by-side layout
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

/** Console errors, page errors and Content-Security-Policy violations, from the first byte on. The map's tiles come from disk (tiles.ts). */
async function watch(page: Page): Promise<string[]> {
  const seen: string[] = [];
  await tilesFromDisk(page);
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
  // Reduced motion: the screens are measured at rest, and a flight of the live map on a software renderer, six browsers at a time,
  // can hold a page for seconds. The motion itself is the workspace test's, further down.
  await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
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
    const m = await map(page, page.locator(".workspace"), mode);
    mapGot = m.got;
    issues.push(...m.issues);
    if (mode === "svg" && tiles.length) issues.push(`?map=svg fetched ${tiles.length} tile request(s)`);
    issues.push(...(await composer(page, { keyboard: phone || touch, touch })));
    // "What you can ask about": one row per topic in the data (DataCoverage.tsx).
    await expect(page.locator(".coverage-table tbody tr")).toHaveCount(8);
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
    const m = await map(page, page.locator(".workspace"), mode);
    mapGot = m.got;
    issues.push(...m.issues);
    // Open what is folded away, so its tables are measured too: one airport's breakdown, and the trace.
    if (screen === "answer-ranking" || screen === "answer-he") {
      await expect(page.locator(".hub-table tbody tr.row")).toHaveCount(16);
      await page.locator(".hub-table .link-btn").first().click();
      await expect(page.locator(".breakdown")).toBeVisible();
      // The weight sliders, changed so the terminal line shows: the long line must scroll inside its chip, not widen the panel past the card.
      await page.locator(".tune-btn").click();
      const slider = page.locator(".weights input[type=range]").first();
      await slider.focus();
      await slider.press("ArrowRight");
      await expect(page.locator(".weights .cli-chip")).toBeVisible();
      const [card, panel] = await Promise.all([answer.boundingBox(), page.locator(".weights").boundingBox()]);
      // Either side: in Hebrew it would run out to the left.
      if (card && panel && (panel.x < card.x - 1 || panel.x + panel.width > card.x + card.width + 1))
        issues.push("weights: the slider panel is wider than the answer card");
      // Only the Hebrew answer is ordered by something other than score: it says so, and can switch to score order.
      const note = page.locator(".sort-note");
      if (screen === "answer-he") {
        await expect(note).toBeVisible();
        await note.locator("button").click();
        await expect(note.locator("button")).toHaveAttribute("aria-pressed", "true");
        // In score order the # column (the score's place) never goes down the table.
        for (const table of await page.locator(".hub-table").all()) {
          const ranks = (await table.locator("tbody tr.row td.rank").allInnerTexts()).filter((x) => x.trim()).map(Number); // a row with no score has no #
          if (ranks.some((r, i) => i > 0 && r < ranks[i - 1]!)) issues.push(`sort: in score order the # column is ${ranks.join(",")}`);
        }
      } else await expect(note).toHaveCount(0);
    } else {
      await expect(page.locator(".hub-table")).toHaveCount(0);
    }
    // The answer has its view on the map: its chip is the pressed one, and its card is the marked one.
    await expect(page.locator(".view-chip[aria-pressed=true]")).toHaveCount(1);
    await expect(page.locator(".exchange.is-active .show-btn")).toHaveAttribute("aria-pressed", "true");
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
  // The same again at the far end of the conversation (the footer, the last table). The window itself never scrolls.
  await page.evaluate(() => document.querySelector(".view:not([hidden]) .panel-scroll, .view-page")?.scrollTo(0, 1e6));
  if (await page.evaluate(() => document.documentElement.scrollHeight > innerHeight + 1 || scrollY > 0))
    issues.push("the window scrolls: the workspace must fill it exactly");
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

// The map-first workspace: the map pane stays while the conversation grows, every answer is a view of it, and rows and dots find each other.
for (const [width, height, scheme, mode] of [
  [1024, 768, "light", "live"],
  [1440, 900, "light", "live"],
  [1440, 900, "dark", "svg"],
  [1920, 1080, "dark", "live"],
] as const)
  test(`workspace: the map stays, views and the row-dot link at ${width} ${scheme} ${mode} @desktop`, async ({ page }, info) => {
    test.setTimeout(120_000); // many steps, two of them flights of the live map
    const seen = await watch(page);
    const issues: string[] = [];
    await page.setViewportSize({ width, height });
    await page.emulateMedia({ colorScheme: scheme });
    await page.goto(mode === "svg" ? "/?map=svg" : "/");
    await expect(page.locator(".overview .top-row").first()).toBeVisible();
    if (mode === "live")
      await page
        .locator(".map-cover.is-shown")
        .waitFor({ timeout: 9000 })
        .catch(() => {});
    // The live map may still come in later (a slow machine): each step asks which map is on screen now.
    const live = async () => (await page.locator(".map-cover.is-shown").count()) > 0;
    const stageBox = () => page.locator(".stage").evaluate((el) => el.getBoundingClientRect().toJSON() as DOMRect);
    /** The card of the marked airport: the live map's popup, or the SVG map's own. */
    const marked = (code: string) => expect(page.locator(".map-pop, .map-tip")).toContainText(code);

    // Landing: a row of a top list marks its dot; a click flies there and offers the question, which is written, not sent.
    const first = page.locator(".top-row").first();
    const code = (await first.getAttribute("data-iata"))!;
    await first.hover();
    await marked(code);
    await first.click();
    await expect(page.locator(".stage-card")).toContainText(code);
    await page.locator(".stage-ask").click();
    await expect(page.locator("#question")).toHaveValue(new RegExp(`^Tell me about ${code}`));
    await expect(page.locator(".answer")).toHaveCount(0);
    // With a question typed, the card adds the code to it.
    await page.locator("#question").fill("How busy is");
    await page.locator(".stage-acts button").first().click();
    await expect(page.locator("#question")).toHaveValue(`How busy is ${code}`);
    // Compare: the card asks for a second airport, and picking one writes the question.
    await page.locator(".stage-acts button").nth(1).click();
    await expect(page.locator(".stage-hint")).toBeVisible();
    const second = page.locator(".top-row").nth(1);
    const code2 = (await second.getAttribute("data-iata"))!;
    await second.click();
    await expect(page.locator("#question")).toHaveValue(`Compare ${code} and ${code2} as candidates for terminal expansion`);
    await expect(page.locator(".stage-hint")).toHaveCount(0);
    await expect(page.locator(".answer")).toHaveCount(0);
    await page.locator("#question").fill("");

    // Two answers: the map pane has not moved, and it takes its share of the window.
    const before = await stageBox();
    await page.locator(".example", { hasText: QUESTIONS.ranking }).click();
    await expect(page.locator(".hub-table tbody tr.row")).toHaveCount(16);
    await page.locator("#question").fill(QUESTIONS.delays);
    await page.locator("#question").press("Enter");
    await expect(page.locator(".answer")).toHaveCount(2);
    await page.waitForTimeout(700);
    const after = await stageBox();
    if (after.x !== before.x || after.y !== before.y || after.width !== before.width || after.height !== before.height)
      issues.push(`the map pane moved after two answers: ${JSON.stringify(before)} to ${JSON.stringify(after)}`);
    if (after.bottom > height + 1 || after.top < 0) issues.push("the map pane is not fully on screen after two answers");
    const share = after.width / width;
    if (share < 0.55 || share > 0.7) issues.push(`the map pane is ${Math.round(share * 100)}% of the window`);
    const panel = await page.locator(".panel").evaluate((el) => el.getBoundingClientRect().width);
    if (panel < 400 || panel > 640) issues.push(`the conversation panel is ${panel} px wide`);
    await page.locator(".panel-scroll").evaluate((el) => el.scrollTo(0, 0));
    if (JSON.stringify(await stageBox()) !== JSON.stringify(after)) issues.push("scrolling the conversation moved the map pane");

    // The history: one chip per answer, the newest pressed; a chip, a card's button and "National view" each change the view.
    const chips = page.locator(".view-chip");
    await expect(chips).toHaveText(["1New England", "2LAX vs SNA"]);
    await expect(chips.nth(1)).toHaveAttribute("aria-pressed", "true");
    await chips.nth(0).click();
    await expect(chips.nth(0)).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".exchange.is-active .bubble-q")).toHaveText(QUESTIONS.ranking);
    await page.locator(".exchange").nth(1).locator(".show-btn").click();
    await expect(chips.nth(1)).toHaveAttribute("aria-pressed", "true");
    await page.locator(".stage-home").click();
    await expect(page.locator(".view-chip[aria-pressed=true]")).toHaveCount(0);
    await expect(page.locator(".stage-home")).toHaveAttribute("aria-pressed", "true");
    await expect(page.locator(".exchange.is-active")).toHaveCount(0);

    // Row to dot, and dot to row, in the answer on show. The row is the first of a table with more rows under it.
    await chips.nth(0).click();
    await page.waitForTimeout(1300); // the flight
    const iata = await page.locator(".exchange.is-active .hub-table").evaluateAll((tables) =>
      tables
        .find((t) => t.querySelectorAll("tr.row").length > 2)!
        .querySelector("tr.row")!
        .getAttribute("data-iata")!,
    );
    const row = page.locator(`.exchange.is-active tr.row[data-iata="${iata}"]`);
    await row.scrollIntoViewIfNeeded();
    await row.hover();
    await marked(iata);
    const dot = (await live()) ? page.locator(".map-pulse") : page.locator(`.us-map g[data-iata="${iata}"] .dot`);
    const at = await dot.evaluate((el) => {
      const r = el.getBoundingClientRect();
      return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
    });
    await page.mouse.move(at.x + 200, at.y + 200); // off the row and off the dot
    await expect(row).not.toHaveClass(/is-linked/);
    // The row leaves the screen by the top edge; the rest of its table is still on it.
    await row.evaluate((el) =>
      document
        .querySelector(".panel-scroll")!
        .scrollBy(0, el.getBoundingClientRect().bottom - document.querySelector(".panel-scroll")!.getBoundingClientRect().top + 4),
    );
    await expect(row).not.toBeInViewport();
    await page.mouse.move(at.x, at.y, { steps: 4 });
    await expect(row).toHaveClass(/is-linked/);
    await expect(row).toBeInViewport();

    issues.push(...(await layout(page, { tap: false })), ...seen);
    const all = [...new Set(issues)];
    appendFileSync(
      join(SHOTS, "runs.ndjson"),
      JSON.stringify({ project: info.project.name, width, scheme, screen: "workspace", asked: mode, issues: all }) + "\n",
    );
    if (all.length)
      await page.screenshot({ path: join(SHOTS, `fail-${info.project.name}-${width}-${scheme}-workspace.png`) }).catch(() => {});
    expect(all, all.join("\n")).toEqual([]);
  });

// A phone in a conversation: the conversation gets the screen. The map band is lower, the example chips are gone, and voice mode
// is a button beside the microphone (a checkbox there would be out of reach in Safari, which does not focus one on a tap).
for (const scheme of ["light", "dark"] as const)
  test(`a phone in a conversation: lower map band, no chips, voice switch at 375 ${scheme} @desktop`, async ({ page }, info) => {
    const seen = await watch(page);
    const issues: string[] = [];
    await page.setViewportSize({ width: 375, height: 667 });
    await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
    await page.goto("/?map=svg");
    await expect(page.locator(".overview .top-row").first()).toBeVisible();
    const band = () => page.locator(".map-stage").evaluate((el) => el.getBoundingClientRect().height);
    const landing = await band();
    const hasVoice = (await page.locator("#voice-mode").count()) > 0; // an engine without speech output has no voice mode at all
    if (hasVoice) await expect(page.locator(".voice-btn")).toBeHidden();
    await page.locator("#question").fill(QUESTIONS.ranking);
    await page.locator(".ask-btn").click();
    await expect(page.locator(".answer")).toBeVisible();
    await page.locator("#question").blur();
    const talk = await band();
    if (talk > 667 * 0.24 + 1) issues.push(`the map band is ${Math.round(talk)} px in a conversation (24vh is ${Math.round(667 * 0.24)})`);
    if (talk >= landing) issues.push("the map band did not get lower once the conversation began");
    await expect(page.locator(".suggest")).toBeHidden();
    await expect(page.locator(".map-toggle")).toBeVisible();
    await page.locator(".map-toggle").click();
    await expect(page.locator(".map-stage")).toBeHidden();
    await page.locator(".map-toggle").click();
    await expect(page.locator(".map-stage")).toBeVisible();
    if (hasVoice) {
      const voice = page.locator(".voice-btn");
      await expect(page.locator(".composer-meta label")).toBeHidden();
      await expect(voice).toHaveAttribute("aria-pressed", "false");
      const colours = () => voice.evaluate((el) => [getComputedStyle(el).backgroundColor, getComputedStyle(el).borderTopColor].join(" "));
      const off = await colours();
      await voice.click();
      await expect(voice).toHaveAttribute("aria-pressed", "true");
      await expect(page.locator("#voice-mode")).toBeChecked();
      // Switched on it looks switched on, with the pointer still over it (as it is after a click, or a tap on a touch screen).
      const accent = await page.evaluate(() => {
        const probe = document.body.appendChild(document.createElement("i"));
        probe.style.cssText = "background: var(--accent-soft); border: 1px solid var(--accent)";
        const cs = getComputedStyle(probe);
        const got = [cs.backgroundColor, cs.borderTopColor].join(" ");
        probe.remove();
        return got;
      });
      await expect.poll(colours).toBe(accent);
      if (off === accent) issues.push("the voice button looks the same on and off");
      await voice.click();
      await expect(voice).toHaveAttribute("aria-pressed", "false");
    }
    issues.push(...(await layout(page, { tap: true })), ...seen);
    const all = [...new Set(issues)];
    appendFileSync(
      join(SHOTS, "runs.ndjson"),
      JSON.stringify({ project: info.project.name, width: 375, scheme, screen: "phone-talk", voice: hasVoice, issues: all }) + "\n",
    );
    expect(all, all.join("\n")).toEqual([]);
  });

// The admin page (#/admin): the summary strip, the problem filter, a card per question, in both themes at a phone and a desktop width.
for (const [width, height] of [
  [320, 568],
  [1920, 1080],
] as const)
  for (const scheme of SCHEMES)
    test(`admin audit dashboard at ${width} ${scheme} @desktop`, async ({ page }, info) => {
      const seen = await watch(page);
      await page.setViewportSize({ width, height });
      await page.emulateMedia({ colorScheme: scheme, reducedMotion: "reduce" });
      await page.context().addCookies([{ name: "e2e", value: "admin", url: info.project.use.baseURL! }]);
      await page.goto("/#/admin");
      const cards = page.locator(".au-card");
      await expect(cards).toHaveCount(5);
      await expect(page.locator(".au-stat").first()).toBeVisible();
      await expect(page.locator(".au-stat", { has: page.getByText("Questions", { exact: true }) }).locator("dd")).toHaveText(/^5/);
      await expect(page.locator(".au-stat", { has: page.getByText("Guard blocks", { exact: true }) }).locator("dd")).toHaveText(/^0/);
      await expect(page.locator(".au-stat", { has: page.getByText("Watch flags", { exact: true }) }).locator("dd")).toHaveText(/^1/);
      await expect(page.locator(".au-stat", { has: page.getByText("Drafts rewritten", { exact: true }) }).locator("dd")).toHaveText(/^1/);
      await expect(cards.first().locator(".au-question")).toHaveAttribute("dir", "auto");
      await expect(page.locator(".au-attempt-warn")).toContainText("timeout");
      // The answer is folded away until asked for.
      const toggle = cards.first().locator(".au-toggle");
      await expect(toggle).toContainText("Show answer (");
      await expect(cards.first().locator(".au-answer-text")).toHaveCount(0);
      await toggle.click();
      await expect(cards.first().locator(".au-answer-text")).toBeVisible();
      // Only problems: the clean "Rank the hubs." row and the old row go; the Flash answer with a watch flag stays.
      await page.getByLabel("Only problems").check();
      await expect(cards).toHaveCount(3);
      await page.getByLabel("Only problems").uncheck();
      await expect(cards).toHaveCount(5);
      // One person's rows come from the server.
      await page.getByLabel("Person").selectOption("second.reader@example-airports.com");
      await expect(cards).toHaveCount(2);
      await page.waitForTimeout(100);
      const issues = [...(await layout(page, { tap: width <= TAP_MAX_WIDTH })), ...seen];
      if (scheme === "light" || width === 320)
        await page.screenshot({ path: join(SHOTS, `admin-${width}-${scheme}.png`), fullPage: false });
      expect(issues, issues.join("\n")).toEqual([]);
    });
