import type { Locator, Page } from "@playwright/test";

// The checks every screen gets, in every browser, width and colour scheme. Each returns a list of problems in plain words
// (empty: nothing wrong), so one test reports everything it found instead of stopping at the first.

export const TAP_MAX_WIDTH = 1023; // at this width and below (a phone, a tablet) every tap target must be 44 px, as in styles.css
export const TAP_PX = 44;

/** Layout: no sideways page scroll, no text cut off or running out of its box, no overlapping controls, tap targets big enough. */
export function layout(page: Page, opts: { tap: boolean }): Promise<string[]> {
  return page.evaluate(
    ({ tap, TAP_PX }) => {
      const issues: string[] = [];
      const add = (line: string) => issues.length < 40 && !issues.includes(line) && issues.push(line);
      const root = document.documentElement;
      const vw = root.clientWidth;
      const name = (el: Element) => {
        const cls = typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : "";
        const text = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 32);
        return `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}${cls}${text ? ` "${text}"` : ""}`;
      };
      const px = (n: number) => Math.round(n * 10) / 10;
      const shown = (el: Element) => {
        if (el.closest("[hidden], [inert], .sr-only, .skip-link")) return false;
        if (!el.checkVisibility({ visibilityProperty: true })) return false;
        const r = el.getBoundingClientRect();
        return r.width > 1.5 && r.height > 1.5; // 1 px boxes are the page's own screen-reader-only text
      };
      /** The closest ancestor that scrolls sideways: what is inside it may be wider than the page on purpose. */
      const scroller = (el: Element): Element | null => {
        for (let at = el.parentElement; at && at !== document.body; at = at.parentElement) {
          const o = getComputedStyle(at).overflowX;
          if (o === "auto" || o === "scroll") return at;
        }
        return null;
      };

      // 1. The page itself must not scroll sideways.
      const wide = Math.max(root.scrollWidth, document.body.scrollWidth);
      if (wide > vw) {
        const out = [...document.body.querySelectorAll("*")]
          .filter((el) => shown(el) && !scroller(el) && el.getBoundingClientRect().right > vw + 1)
          .filter((el, _, all) => !all.some((other) => other !== el && el.contains(other)))
          .slice(0, 3)
          .map((el) => `${name(el)} ends at ${px(el.getBoundingClientRect().right)}`);
        add(`horizontal overflow: the page is ${wide} px wide in a ${vw} px viewport (${out.join("; ") || "no single element found"})`);
      }

      // 2. Text: not cut off, not outside its box, not off the screen.
      const BOXES = "button, a, th, td, label, summary, .chip, .pill, .badge, .meta-chip, .tile, .flag";
      for (const el of document.body.querySelectorAll<HTMLElement>("*")) {
        if (!shown(el) || el.closest("svg, .map-host, pre, code")) continue;
        if (![...el.childNodes].some((n) => n.nodeType === 3 && n.textContent!.trim())) continue;
        // The element's own text only: a child (a screen-reader-only span, a nested button) is measured on its own turn.
        const t = { left: Infinity, right: -Infinity, top: Infinity, bottom: -Infinity };
        for (const node of el.childNodes) {
          if (node.nodeType !== 3 || !node.textContent!.trim()) continue;
          const range = document.createRange();
          range.selectNodeContents(node);
          for (const r of range.getClientRects()) {
            t.left = Math.min(t.left, r.left);
            t.right = Math.max(t.right, r.right);
            t.top = Math.min(t.top, r.top);
            t.bottom = Math.max(t.bottom, r.bottom);
          }
        }
        if (t.right - t.left < 1) continue;
        let ellipsis = false; // cut with "..." on purpose
        let scrolls = false;
        for (let at: HTMLElement | null = el; at && at !== document.body; at = at.parentElement) {
          const cs = getComputedStyle(at);
          if (cs.textOverflow === "ellipsis" || cs.webkitLineClamp !== "none") ellipsis = true;
          if (/auto|scroll/.test(cs.overflowX)) {
            scrolls = true;
            break;
          }
          if (/hidden|clip/.test(cs.overflowX) && !ellipsis) {
            const r = at.getBoundingClientRect();
            if (t.right > r.right + 1.5 || t.left < r.left - 1.5)
              add(`clipped text: ${name(el)} is cut by ${name(at)} (text ${px(t.left)}-${px(t.right)}, box ${px(r.left)}-${px(r.right)})`);
          }
          if (/hidden|clip/.test(cs.overflowY) && !ellipsis && at === el && el.scrollHeight > el.clientHeight + 2)
            add(`clipped text: ${name(el)} is ${el.scrollHeight} px of text in ${el.clientHeight} px`);
        }
        if (!scrolls && !ellipsis && (t.right > vw + 1 || t.left < -1))
          add(`text off screen: ${name(el)} spans ${px(t.left)}-${px(t.right)} of ${vw}`);
        const box = el.closest(BOXES);
        if (box && !ellipsis && getComputedStyle(box).display !== "inline" && !(scroller(el) && box.contains(scroller(el)))) {
          const r = box.getBoundingClientRect();
          if (t.right > r.right + 1.5 || t.left < r.left - 1.5 || t.bottom > r.bottom + 2 || t.top < r.top - 2)
            add(`text outside its box: ${name(el)} in ${name(box)}`);
        }
      }

      // 3. Controls that sit next to each other must not overlap.
      const ROWS =
        ".app-header-inner, .app-nav, .composer-box, .composer-actions, .composer-meta, .answer-head, .answer-tools, .stats, .kpis, .seg, .meta-row, .thinking-head, .stage-history, .stage-nav, .stage-card-head, .disc > summary, .weights-foot, .breakdown-head, tr, .cli";
      const overlap = (a: Element, b: Element) => {
        const p = a.getBoundingClientRect();
        const q = b.getBoundingClientRect();
        return Math.min(p.right, q.right) - Math.max(p.left, q.left) > 1.5 && Math.min(p.bottom, q.bottom) - Math.max(p.top, q.top) > 1.5;
      };
      for (const row of document.body.querySelectorAll(ROWS)) {
        if (!shown(row)) continue;
        const kids = [...row.children].filter(shown);
        for (let i = 0; i < kids.length; i++)
          for (let j = i + 1; j < kids.length; j++)
            if (overlap(kids[i]!, kids[j]!)) add(`overlap: ${name(kids[i]!)} and ${name(kids[j]!)} in ${name(row).split(" ")[0]}`);
      }
      // What floats on the map must not lie on each other: the view chips and "National view" along the top; the legend, the view
      // and zoom buttons and the live map's credit line along the bottom. (The card of a picked airport is a pop-up: it may cover the credit.)
      for (const stage of document.querySelectorAll(".stage")) {
        const parts = [
          ...stage.querySelectorAll(".stage-history, .stage-controls, .stage-nav, .stage-legend, .maplibregl-ctrl-attrib"),
        ].filter(shown);
        for (let i = 0; i < parts.length; i++)
          for (let j = i + 1; j < parts.length; j++)
            if (overlap(parts[i]!, parts[j]!)) add(`overlap on the map: ${name(parts[i]!)} and ${name(parts[j]!)}`);
      }

      // 4. Tap targets. A link inside a sentence is exempt (WCAG 2.5.8: inline); a checkbox or slider counts with its label.
      if (tap) {
        const targets = document.body.querySelectorAll<HTMLElement>(
          "a[href], button, input, select, textarea, summary, [role=button], [tabindex]:not([tabindex='-1'])",
        );
        for (const el of targets) {
          if (!shown(el) || el.matches(":disabled, pre, canvas")) continue;
          if (el.matches("a") && getComputedStyle(el).display === "inline") continue;
          const floor = TAP_PX; // the dots of the map are not controls of their own: the rows of the lists and tables are the way in
          const box = el.matches("input[type=checkbox], input[type=radio], input[type=range]") ? (el.closest("label") ?? el) : el;
          const r = box.getBoundingClientRect();
          if (r.width < floor - 0.5 || r.height < floor - 0.5) add(`tap target ${px(r.width)}x${px(r.height)}: ${name(el)}`);
        }
      }
      return issues;
    },
    { tap: opts.tap, TAP_PX },
  );
}

export type MapMode = "live" | "svg";

/**
 * The map pane (`scope` is the workspace): the MapLibre canvas has come in over the SVG map, or the SVG map has stayed. Either way it must be a drawn
 * map, never an empty box. With `?map=svg` there must be no canvas at all. Returns what was on screen and what was wrong with it.
 */
export async function map(page: Page, scope: Locator, asked: MapMode): Promise<{ got: MapMode | "none"; issues: string[] }> {
  const figure = scope.locator(".stage").first();
  if ((await figure.count()) === 0) return { got: "none", issues: ["no map on this screen"] };
  if (!(await figure.isVisible())) return { got: "none", issues: ["the map pane is not on screen"] };
  const cover = figure.locator(".map-cover.is-shown");
  // The live map fades in when it is complete; the page itself gives up after 4 s (LOAD_TIMEOUT_MS) and keeps the SVG map.
  if (asked === "live") await cover.waitFor({ state: "attached", timeout: 9000 }).catch(() => {});
  else await page.waitForTimeout(300);
  await page.waitForTimeout(350); // the fade
  const got: MapMode = (await cover.count()) > 0 ? "live" : "svg";
  const issues: string[] = [];
  if (asked === "svg" && (got === "live" || (await page.locator("canvas").count()) > 0))
    issues.push("?map=svg: a live map canvas is on the page");
  const frame = figure.locator(".map-frame");
  const facts = await frame.evaluate((el, live) => {
    const r = el.getBoundingClientRect();
    const canvas = el.querySelector<HTMLCanvasElement>("canvas.maplibregl-canvas");
    const svg = el.querySelector<SVGSVGElement>("svg.us-map");
    const s = svg?.getBoundingClientRect();
    return {
      w: r.width,
      h: r.height,
      canvas: canvas ? [canvas.getBoundingClientRect().width, canvas.getBoundingClientRect().height] : null,
      svg: s ? [s.width, s.height] : null,
      svgSeen: !!svg && svg.checkVisibility({ visibilityProperty: true, opacityProperty: true }),
      land: svg?.querySelectorAll("path.map-land").length ?? 0,
      dots: live ? el.querySelectorAll(".maplibregl-canvas").length : (svg?.querySelectorAll("circle.dot").length ?? 0),
    };
  }, got === "live");
  if (facts.w < 200 || facts.h < 100) issues.push(`map frame is ${Math.round(facts.w)}x${Math.round(facts.h)}`);
  if (got === "live") {
    if (!facts.canvas || facts.canvas[0]! < 200 || facts.canvas[1]! < 100)
      issues.push(`live map canvas is ${JSON.stringify(facts.canvas)}`);
  } else {
    if (!facts.svg || !facts.svgSeen || facts.svg[0]! < 200) issues.push(`SVG map not visible (${JSON.stringify(facts.svg)})`);
    if (facts.land === 0 || facts.dots === 0) issues.push(`SVG map has ${facts.land} land shapes and ${facts.dots} dots`);
  }
  // A drawn map has land, water, lines and dots; an empty box is one flat colour. Count the pixels of the picture's most common colour.
  const png = (await frame.screenshot()).toString("base64");
  const flat = await page.evaluate(async (data) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const c = document.createElement("canvas");
    c.width = img.width;
    c.height = img.height;
    const g = c.getContext("2d")!;
    g.drawImage(img, 0, 0);
    const px = new Uint32Array(g.getImageData(0, 0, c.width, c.height).data.buffer);
    const count = new Map<number, number>();
    for (let i = 0; i < px.length; i += 7) count.set(px[i]!, (count.get(px[i]!) ?? 0) + 1);
    return { share: Math.max(...count.values()) / Math.ceil(px.length / 7), colours: count.size };
  }, png);
  if (flat.share > 0.97 || flat.colours < 4)
    issues.push(`blank map box: ${Math.round(flat.share * 100)}% of the ${got} map is one colour (${flat.colours} colours in all)`);
  return { got, issues };
}

/** Reading direction of an answer (or of the progress card): Hebrew runs right to left, the page around it and the data stay left to right. */
export function direction(page: Page, lang: "he" | "en", card: ".answer" | ".thinking"): Promise<string[]> {
  return page.evaluate(
    ({ lang, card }) => {
      const issues: string[] = [];
      const want = lang === "he" ? "rtl" : "ltr";
      const dirOf = (el: Element) => getComputedStyle(el).direction;
      const left = (el: Element) => el.getBoundingClientRect().left;
      const must = (sel: string, dir: string, within: ParentNode = document) => {
        const el = within.querySelector(sel);
        if (!el) return void issues.push(`direction: ${sel} is missing`);
        if (dirOf(el) !== dir) issues.push(`direction: ${sel} is ${dirOf(el)}, expected ${dir}`);
      };
      // The document follows the conversation (screen-reader voice, mirrored page); the header words stay English and ltr.
      if (dirOf(document.documentElement) !== want) issues.push(`direction: the page itself is not ${want}`);
      if (document.documentElement.lang !== lang)
        issues.push(`direction: the document language is ${document.documentElement.lang}, expected ${lang}`);
      if (document.documentElement.scrollWidth !== document.documentElement.clientWidth)
        issues.push("direction: the page scrolls sideways by a pixel");
      must(".app-header", "ltr");
      const exchange = [...document.querySelectorAll(".exchange")].at(-1);
      if (!exchange) return ["direction: no exchange on the page"];
      must(".bubble-q", want, exchange);
      must(card, want, exchange);
      // The agent's mark leads the card: on the right in Hebrew, on the left in English.
      const head = exchange.querySelector(".answer-head, .thinking-head");
      const mark = head?.querySelector(".agent-mark");
      const next = mark?.nextElementSibling;
      if (mark && next && left(mark) > left(next) !== (want === "rtl")) issues.push(`direction: the card's head is not laid out ${want}`);
      if (card === ".thinking") {
        must(".thinking-steps", want, exchange);
        must(".thinking .meta-chip", "ltr", exchange);
        return issues;
      }
      // Prose with Hebrew letters is rtl and starts at the right edge; codes and data stay ltr.
      const p = exchange.querySelector(".md p");
      if (!p) issues.push("direction: the answer has no paragraph");
      else {
        if (dirOf(p) !== want) issues.push(`direction: the answer's first paragraph is ${dirOf(p)}`);
        const range = document.createRange();
        range.selectNodeContents(p);
        const rects = [...range.getClientRects()].filter((r) => r.width > 0);
        const box = p.getBoundingClientRect();
        // Every line starts at the start edge, the last (short) one too.
        const lastTop = Math.max(...rects.map((r) => r.top));
        for (const line of [rects, rects.filter((r) => r.top > lastTop - 4)]) {
          const gap = want === "rtl" ? box.right - Math.max(...line.map((r) => r.right)) : Math.min(...line.map((r) => r.left)) - box.left;
          if (gap > 3)
            issues.push(
              `direction: a line of the first paragraph starts ${Math.round(gap)} px from the ${want === "rtl" ? "right" : "left"} edge`,
            );
        }
      }
      must(".cli-chip", "ltr", exchange);
      must("details.trace pre", "ltr", exchange);
      // The page reads the way the conversation does: in Hebrew the map pane is on the right of the conversation (side by side only).
      const pane = document.querySelector(".map-pane")!.getBoundingClientRect();
      const panel = document.querySelector(".panel")!.getBoundingClientRect();
      if (Math.abs(pane.top - panel.top) < 2 && pane.left > panel.left !== (want === "rtl"))
        issues.push(`direction: the map pane is on the ${pane.left > panel.left ? "right" : "left"} in a ${want} conversation`);
      const table = exchange.querySelector(".hub-table");
      if (table) {
        must(".ranking", want, exchange);
        const cells = [...table.querySelectorAll("tbody tr.row:first-child > *")].filter((c) => c.getClientRects().length > 0); // the columns that gave way are not laid out
        if (cells.length > 1 && left(cells[0]!) > left(cells[cells.length - 1]!) !== (want === "rtl"))
          issues.push(`direction: the ranking table's columns do not run ${want}`);
      }
      return issues;
    },
    { lang, card },
  );
}

/** What has the keyboard focus, and whether a reader can see that. */
function focusState(page: Page) {
  return page.evaluate(() => {
    const el = document.activeElement as HTMLElement | null;
    if (!el || el === document.body) return null;
    const cls = typeof el.className === "string" && el.className ? "." + el.className.trim().split(/\s+/).slice(0, 2).join(".") : "";
    const text = (el.getAttribute("aria-label") ?? el.textContent ?? "").trim().replace(/\s+/g, " ").slice(0, 32);
    const id = `${el.tagName.toLowerCase()}${el.id ? "#" + el.id : ""}${cls}${text ? ` "${text}"` : ""}`;
    const cs = getComputedStyle(el);
    const outlined = cs.outlineStyle !== "none" && (cs.outlineStyle === "auto" || parseFloat(cs.outlineWidth) >= 2);
    // One control shows its focus on something else: the question box on the box around it.
    const around = el.closest(".composer-box:focus-within");
    const visible =
      outlined ||
      (!!el.closest(".maplibregl-ctrl") && cs.boxShadow !== "none") ||
      (!!around && getComputedStyle(around).boxShadow.includes("0px 0px 0px 3px"));
    // In view, and not under the header or the docked composer: one of three points of it must be the thing on top there.
    const r = el.getBoundingClientRect();
    const x = Math.min(Math.max(r.left + r.width / 2, 1), innerWidth - 1);
    const room = (document.querySelector(".composer-dock")?.getBoundingClientRect().top || innerHeight) - 60;
    const tall = r.height > room; // a scrolling table that takes the focus in Firefox: bigger than the room there is, so part of it is always covered
    const onTop =
      tall ||
      [r.top + r.height / 2, r.top + 3, r.bottom - 3].some((y) => {
        if (y < 0 || y > innerHeight) return false;
        const top = document.elementFromPoint(x, y);
        return !!top && (el.contains(top) || top.contains(el));
      });
    // An outline is drawn outside the box: a scrolling ancestor that is no bigger than the box cuts it off.
    let cut = "";
    if (outlined && cs.outlineStyle !== "auto") {
      const reach = parseFloat(cs.outlineWidth) + parseFloat(cs.outlineOffset);
      for (let at = el.parentElement; at && at !== document.body; at = at.parentElement) {
        const o = getComputedStyle(at);
        if (o.overflowX === "visible" && o.overflowY === "visible") continue;
        const b = at.getBoundingClientRect();
        const room = Math.min(r.top - b.top, b.bottom - r.bottom); // above and below; sideways the ancestor may scroll
        if (room < reach - 1.5 && room > -1)
          cut = `${at.tagName.toLowerCase()}.${at.className} leaves ${Math.round(room)} px for a ${reach} px ring`;
        break;
      }
    }
    return { id, visible, onTop, cut, w: Math.round(r.width), h: Math.round(r.height) };
  });
}

/** Tab through the whole page: every stop must show its focus, be on screen and not be covered. */
export async function focusWalk(page: Page, key: string, max = 70): Promise<{ stops: string[]; issues: string[] }> {
  const stops: string[] = [];
  const issues: string[] = [];
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.mouse.click(2, 2).catch(() => {}); // the walk starts from the top of the document
  for (let i = 0; i < max; i++) {
    await page.keyboard.press(key);
    const at = await focusState(page);
    if (!at) break; // the focus left the page: the walk is over
    if (stops.includes(at.id) && stops[0] === at.id) break; // back at the first stop
    stops.push(at.id);
    if (!at.visible) issues.push(`focus not visible on ${at.id}`);
    if (!at.onTop) issues.push(`focused but covered or off screen: ${at.id}`);
    if (at.cut) issues.push(`focus ring cut off on ${at.id}: ${at.cut}`);
  }
  if (stops.length < 4) issues.push(`the Tab key reached only ${stops.length} stop(s): ${stops.join(", ")}`);
  return { stops, issues: [...new Set(issues)] };
}

/** The composer: on screen, takes text, grows with it without leaving the screen, and its send button can be pressed. */
export async function composer(page: Page, opts: { keyboard: boolean; touch: boolean }): Promise<string[]> {
  const issues: string[] = [];
  const box = page.locator("#question");
  const send = page.locator(".ask-btn");
  const inView = () =>
    page.evaluate(() => {
      const q = document.getElementById("question")!.getBoundingClientRect();
      const b = document.querySelector(".ask-btn")!;
      const s = b.getBoundingClientRect();
      const top = document.elementFromPoint(s.left + s.width / 2, s.top + s.height / 2);
      const head = document.querySelector(".app-header")!.getBoundingClientRect();
      return {
        box: q.top >= 0 && q.bottom <= innerHeight + 1 && q.left >= 0 && q.right <= innerWidth + 1,
        boxW: q.width,
        boxH: q.height,
        send: s.top >= 0 && s.bottom <= innerHeight + 1 && s.right <= innerWidth + 1 && !!top && b.contains(top),
        dockTop: document.querySelector(".composer-dock")!.getBoundingClientRect().top,
        headBottom: getComputedStyle(document.querySelector(".app-header")!).position === "sticky" ? head.bottom : 0,
        vh: innerHeight,
        font: parseFloat(getComputedStyle(document.getElementById("question")!).fontSize),
        focused: document.activeElement?.id === "question",
      };
    });
  let at = await inView();
  if (!at.box) issues.push("composer: the question box is not fully on screen");
  if (!at.send) issues.push("composer: the send button is off screen or covered");
  if (at.boxW < 120) issues.push(`composer: the question box is only ${Math.round(at.boxW)} px wide`);
  if (at.font < 16) issues.push(`composer: the question box's text is ${at.font} px (under 16 px iOS Safari zooms the page on focus)`);
  if (opts.touch) await box.tap();
  else await box.click();
  await box.pressSequentially("Is BOS a strong candidate?");
  if ((await box.inputValue()) !== "Is BOS a strong candidate?") issues.push("composer: typed text did not arrive in the box");
  for (let i = 0; i < 8; i++) {
    await box.press("Shift+Enter");
    await box.pressSequentially("line");
  }
  at = await inView();
  if (!(await box.inputValue()).includes("\n")) issues.push("composer: Shift+Enter did not make a new line");
  if (at.boxH < 60) issues.push(`composer: the box did not grow with nine lines of text (${Math.round(at.boxH)} px)`);
  if (!at.box || !at.send) issues.push("composer: with nine lines of text the box or the send button leaves the screen");
  if (at.dockTop < at.headBottom) issues.push("composer: with nine lines of text the dock runs under the header");
  if (opts.keyboard) {
    // No engine draws an on-screen keyboard in a test. What a keyboard does to the page is take the bottom of the screen away,
    // so do that: the viewport loses 300 px while the box has the focus. The box and its button must still be on screen.
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: size.width, height: Math.max(260, size.height - 300) });
    await page.waitForTimeout(150);
    at = await inView();
    if (!at.focused) issues.push("composer (keyboard up): the box lost the focus");
    if (!at.box || !at.send) issues.push(`composer (keyboard up, ${at.vh} px left): the box or the send button is off screen`);
    await page.setViewportSize(size);
  }
  await box.fill("");
  if (await send.isDisabled()) issues.push("composer: the send button is disabled while nothing is being answered");
  return issues;
}
