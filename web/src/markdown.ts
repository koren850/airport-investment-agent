import { createElement as h, type ReactNode } from "react";

// A small, safe markdown renderer for the model's answer. It builds React elements only (never HTML strings), so any
// tag in the text is shown as text. It knows: paragraphs, **bold**, `code`, bullet and numbered lists, # headings,
// ``` fences, --- rules and links (https only). Everything else stays as the text the model wrote.
// Every search looks only a fixed distance ahead (MAX_SPAN, MAX_URL), so the cost grows with the length of the text
// times that distance, never with its square.

/** A piece of text inside a block. Bold and link labels hold pieces of their own; `bare` is a link written as a plain address. */
export type Inline =
  | { t: "text"; v: string }
  | { t: "bold"; c: Inline[] }
  | { t: "code"; v: string }
  | { t: "link"; href: string; c: Inline[]; bare: boolean };

/** One block of an answer. */
export type Block =
  | { t: "p"; c: Inline[] }
  | { t: "h"; level: number; c: Inline[] }
  | { t: "ul"; items: Inline[][] }
  | { t: "ol"; start: number; items: Inline[][] }
  | { t: "pre"; v: string }
  | { t: "hr" };

const MAX_SPAN = 600; // the longest bold, code or link text looked for
const MAX_URL = 2000;

/** The address when it is a plain https URL without a user part, else null. Nothing but https ever becomes a link. */
export function safeHref(raw: string): string | null {
  if (raw.length > MAX_URL || !/^https:\/\/[^\s<>"'`\\]+$/i.test(raw)) return null;
  for (let i = 0; i < raw.length; i++) if (raw.charCodeAt(i) < 0x20 || raw.charCodeAt(i) === 0x7f) return null;
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && u.hostname && !u.username && !u.password ? u.href : null;
  } catch {
    return null;
  }
}

/** Where `needle` first appears in the next `max` characters from `from`, or -1. */
function find(s: string, needle: string, from: number, max = MAX_SPAN): number {
  const at = s.slice(from, from + max + needle.length).indexOf(needle);
  return at === -1 ? -1 : from + at;
}

const BARE_URL = /https:\/\/[^\s<>"'`\\\])]{1,2000}/y; // bounded like MAX_URL
const URL_END = /[\s<>"'`\\\])]/; // the characters BARE_URL stops at
const TRAILING = ".,;:!?*";
/** The address without the punctuation that ends the sentence around it. */
function trimUrl(raw: string): string {
  let end = raw.length;
  while (end > 0 && TRAILING.includes(raw[end - 1]!)) end--;
  return raw.slice(0, end);
}

/** `links` is false inside a link label: bold and code are still read there, another link is not. */
export function parseInline(s: string, depth = 0, links = true): Inline[] {
  const out: Inline[] = [];
  let text = "";
  const flush = () => {
    if (text) {
      out.push({ t: "text", v: text });
      text = "";
    }
  };
  let i = 0;
  while (i < s.length) {
    const ch = s[i]!;
    if (ch === "`") {
      const end = find(s, "`", i + 1);
      if (end > i + 1 && !s.slice(i + 1, end).includes("\n")) {
        flush();
        out.push({ t: "code", v: s.slice(i + 1, end) });
        i = end + 1;
        continue;
      }
    } else if (ch === "*" && s[i + 1] === "*" && depth < 3) {
      const end = find(s, "**", i + 2);
      const inner = end === -1 ? "" : s.slice(i + 2, end);
      if (inner && inner.trim() === inner && !inner.includes("\n\n")) {
        flush();
        out.push({ t: "bold", c: parseInline(inner, depth + 1, links) });
        i = end + 2;
        continue;
      }
    } else if (ch === "[" && links) {
      const mid = find(s, "](", i + 1);
      const end = mid === -1 ? -1 : find(s, ")", mid + 2, MAX_URL);
      if (end !== -1) {
        const label = s.slice(i + 1, mid);
        const href = safeHref(s.slice(mid + 2, end).trim());
        if (href && label.trim() && !label.includes("[") && !label.includes("\n")) {
          flush();
          out.push({ t: "link", href, c: parseInline(label, depth, false), bare: false });
          i = end + 1;
          continue;
        }
      }
    } else if (ch === "h" && links && s.startsWith("https://", i) && (i === 0 || !/[\w/]/.test(s[i - 1]!))) {
      BARE_URL.lastIndex = i;
      const m = BARE_URL.exec(s);
      // An address longer than the bound is left as text: a link to a cut-off address would point somewhere else.
      if (m && BARE_URL.lastIndex < s.length && !URL_END.test(s[BARE_URL.lastIndex]!)) {
        let end = BARE_URL.lastIndex;
        while (end < s.length && !URL_END.test(s[end]!)) end++; // the whole run, so its tail is not read as markdown or as a new address
        text += s.slice(i, end);
        i = end;
        continue;
      }
      const raw = m ? trimUrl(m[0]) : "";
      const href = raw ? safeHref(raw) : null;
      if (raw && href) {
        flush();
        out.push({ t: "link", href, c: [{ t: "text", v: raw }], bare: true });
        i += raw.length;
        continue;
      }
    }
    text += ch;
    i++;
  }
  flush();
  return out;
}

const HEADING = /^ {0,3}(#{1,6})[ \t]+(\S.*)$/;
const BULLET = /^[ \t]*[-*+•][ \t]+(\S.*)$/;
const NUMBERED = /^[ \t]*(\d{1,3})[.)][ \t]+(\S.*)$/;
const RULE = /^(?:-{3,}|\*{3,}|_{3,})$/;

/**
 * The text as blocks, read line by line. A fence, a blank line, a rule, a heading or a list item ends the paragraph before it; an
 * indented line under a list item joins that item. A fence that is never closed takes the rest of the text.
 */
export function parseMarkdown(src: string): Block[] {
  const lines = src.replace(/\r\n?/g, "\n").split("\n");
  const blocks: Block[] = [];
  let para: string[] = [];
  let list: { ordered: boolean; start: number; items: string[] } | null = null;
  const flushPara = () => {
    if (para.length) {
      blocks.push({ t: "p", c: parseInline(para.join("\n")) });
      para = [];
    }
  };
  const flushList = () => {
    if (!list) return;
    const items = list.items.map((x) => parseInline(x));
    blocks.push(list.ordered ? { t: "ol", start: list.start, items } : { t: "ul", items });
    list = null;
  };
  const flush = () => {
    flushPara();
    flushList();
  };

  for (let n = 0; n < lines.length; n++) {
    const line = lines[n]!;
    const trimmed = line.trim();
    if (trimmed.startsWith("```")) {
      flush();
      const body: string[] = [];
      for (n++; n < lines.length && !lines[n]!.trim().startsWith("```"); n++) body.push(lines[n]!);
      blocks.push({ t: "pre", v: body.join("\n") });
      continue;
    }
    if (!trimmed) {
      flush();
      continue;
    }
    if (RULE.test(trimmed)) {
      flush();
      blocks.push({ t: "hr" });
      continue;
    }
    const head = HEADING.exec(line);
    if (head) {
      flush();
      blocks.push({ t: "h", level: head[1]!.length, c: parseInline(head[2]!.replace(/[ \t]+#+[ \t]*$/, "").trim()) });
      continue;
    }
    const bullet = BULLET.exec(line);
    const numbered = bullet ? null : NUMBERED.exec(line);
    if (bullet || numbered) {
      flushPara();
      const ordered = Boolean(numbered);
      if (list && list.ordered !== ordered) flushList();
      list ??= { ordered, start: numbered ? Number(numbered[1]) : 1, items: [] };
      list.items.push((bullet ? bullet[1] : numbered![2])!);
      continue;
    }
    // An indented line under a list item belongs to that item.
    if (list && /^(?: {2,}|\t)/.test(line)) {
      list.items[list.items.length - 1] += "\n" + trimmed;
      continue;
    }
    flushList();
    para.push(line.trimEnd());
  }
  flush();
  return blocks;
}

/** Inline pieces as React nodes. Links open in a new tab with rel="noopener noreferrer"; code and bare addresses are always left-to-right. */
function inlineNodes(nodes: Inline[]): ReactNode[] {
  return nodes.map((x, i) => {
    switch (x.t) {
      case "text":
        return x.v;
      case "bold":
        return h("strong", { key: i }, inlineNodes(x.c));
      case "code":
        return h("code", { key: i, dir: "ltr" }, x.v);
      case "link":
        return h(
          "a",
          { key: i, href: x.href, target: "_blank", rel: "noopener noreferrer", dir: x.bare ? "ltr" : undefined },
          inlineNodes(x.c),
        );
    }
  });
}

/** The text of inline pieces without the markup: what the direction of a block is judged on. */
const plain = (nodes: Inline[]): string => nodes.map((x) => (x.t === "text" || x.t === "code" ? x.v : plain(x.c))).join("");
const HEADING_TAG = ["h3", "h3", "h4", "h5", "h5", "h5"] as const; // the page already has h1 and h2

/** The `dir` attribute of a block. */
export type Dir = "ltr" | "rtl" | "auto";
const RTL_LETTER = /[֐-ࣿיִ-﷿ﹰ-﻿]/;
/** The direction of one block. In a Hebrew answer a block with any Hebrew letter is right-to-left even when it starts with "BOS"; a block with none (codes, numbers, English data) stays left-to-right. Elsewhere the browser decides from the first strong letter. */
export const blockDir = (text: string, lang: "he" | "en"): Dir => (lang === "he" ? (RTL_LETTER.test(text) ? "rtl" : "ltr") : "auto");

/** The answer as React elements. */
export function Markdown({ text, lang = "en" }: { text: string; lang?: "he" | "en" }): ReactNode {
  return parseMarkdown(text).map((b, i) => {
    switch (b.t) {
      case "p":
        return h("p", { key: i, dir: blockDir(plain(b.c), lang) }, inlineNodes(b.c));
      case "h":
        return h(HEADING_TAG[b.level - 1] ?? "h5", { key: i, dir: blockDir(plain(b.c), lang) }, inlineNodes(b.c));
      case "ul":
        return h(
          "ul",
          { key: i, dir: blockDir(b.items.map(plain).join(" "), lang) },
          b.items.map((it, j) => h("li", { key: j }, inlineNodes(it))),
        );
      case "ol":
        return h(
          "ol",
          { key: i, start: b.start, dir: blockDir(b.items.map(plain).join(" "), lang) },
          b.items.map((it, j) => h("li", { key: j }, inlineNodes(it))),
        );
      case "pre":
        return h("pre", { key: i, dir: "ltr" }, h("code", null, b.v));
      case "hr":
        return h("hr", { key: i });
    }
  });
}
