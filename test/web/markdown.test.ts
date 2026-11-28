import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { blockDir, Markdown, parseInline, parseMarkdown, safeHref } from "../../web/src/markdown.js";

const html = (text: string, lang: "he" | "en" = "en") => renderToStaticMarkup(createElement(Markdown, { text, lang }));

describe("markdown blocks", () => {
  it("splits paragraphs on blank lines and keeps single line breaks inside one", () => {
    expect(parseMarkdown("one\ntwo\n\nthree")).toEqual([
      { t: "p", c: [{ t: "text", v: "one\ntwo" }] },
      { t: "p", c: [{ t: "text", v: "three" }] },
    ]);
  });
  it("reads '-' bullets, the style the prompt asks for, as one list", () => {
    expect(html("Top three:\n- BGR scores 72\n- PWM scores 64\n* BTV\n• MHT")).toBe(
      '<p dir="auto">Top three:</p><ul dir="auto"><li>BGR scores 72</li><li>PWM scores 64</li><li>BTV</li><li>MHT</li></ul>',
    );
  });
  it("reads numbered lists and keeps the first number", () => {
    expect(html("3. three\n4) four")).toBe('<ol start="3" dir="auto"><li>three</li><li>four</li></ol>');
  });
  it("an indented line belongs to the list item above; a plain line ends the list", () => {
    const blocks = parseMarkdown("- first\n  more\nafter");
    expect(blocks.map((b) => b.t)).toEqual(["ul", "p"]);
    expect(blocks[0]).toMatchObject({ items: [[{ t: "text", v: "first\nmore" }]] });
  });
  it("a bullet list after a numbered list is a new list", () => expect(parseMarkdown("1. a\n- b").map((b) => b.t)).toEqual(["ol", "ul"]));
  it("headings become h3-h5 (the page owns h1 and h2)", () => {
    expect(html("# Title\n## Sub ##\n### Third\n###### Deep")).toBe(
      '<h3 dir="auto">Title</h3><h3 dir="auto">Sub</h3><h4 dir="auto">Third</h4><h5 dir="auto">Deep</h5>',
    );
  });
  it("does not take text that only looks like markdown", () => {
    expect(html("#1 airport")).toBe('<p dir="auto">#1 airport</p>'); // no space after #
    expect(html("-5% growth")).toBe('<p dir="auto">-5% growth</p>'); // no space after -
    expect(html("2025. A year, not a list")).toBe('<p dir="auto">2025. A year, not a list</p>');
    expect(html("5 * 3 * 2 and a_b_c")).toBe('<p dir="auto">5 * 3 * 2 and a_b_c</p>');
  });
  it("fenced code keeps its text as it is, and an open fence runs to the end", () => {
    expect(html("```sh\nnpm run airport -- ask '**x**'\n```")).toBe(
      '<pre dir="ltr"><code>npm run airport -- ask &#x27;**x**&#x27;</code></pre>',
    );
    expect(parseMarkdown("```\n<b>raw</b>")).toEqual([{ t: "pre", v: "<b>raw</b>" }]);
  });
  it("draws a rule", () => expect(html("a\n\n---\n\nb")).toBe('<p dir="auto">a</p><hr/><p dir="auto">b</p>'));
  it("an empty answer renders nothing", () => expect(html("  \n\n ")).toBe(""));
});

describe("markdown inline", () => {
  it("bold and code", () => {
    expect(html("**BGR** scores `72`.")).toBe('<p dir="auto"><strong>BGR</strong> scores <code dir="ltr">72</code>.</p>');
  });
  it("code inside bold; markdown inside code stays text", () => {
    expect(html("**use `score`** and `**not bold**`")).toBe(
      '<p dir="auto"><strong>use <code dir="ltr">score</code></strong> and <code dir="ltr">**not bold**</code></p>',
    );
  });
  it("an unclosed marker stays as the text the model wrote", () => {
    expect(html("a ** b and `c")).toBe('<p dir="auto">a ** b and `c</p>');
    expect(html("**")).toBe('<p dir="auto">**</p>');
  });
  it("https links open in a new tab without a referrer or opener", () => {
    expect(html("See [the FAA data](https://www.faa.gov/data?a=1&b=2).")).toBe(
      '<p dir="auto">See <a href="https://www.faa.gov/data?a=1&amp;b=2" target="_blank" rel="noopener noreferrer">the FAA data</a>.</p>',
    );
  });
  it("a bare https address is a link, without the full stop after it", () => {
    expect(html("Source: https://www.bts.gov/t100.")).toBe(
      '<p dir="auto">Source: <a href="https://www.bts.gov/t100" target="_blank" rel="noopener noreferrer" dir="ltr">https://www.bts.gov/t100</a>.</p>',
    );
  });
});

describe("markdown bounds", () => {
  it("bold inside a link label is read; a link inside a link label is not", () => {
    expect(html("[**FAA** data](https://www.faa.gov/)")).toBe(
      '<p dir="auto"><a href="https://www.faa.gov/" target="_blank" rel="noopener noreferrer"><strong>FAA</strong> data</a></p>',
    );
    expect(html("[see https://evil.example/x](https://www.faa.gov/)")).toBe(
      '<p dir="auto"><a href="https://www.faa.gov/" target="_blank" rel="noopener noreferrer">see https://evil.example/x</a></p>',
    );
  });
  it("strips every trailing punctuation mark from a bare address", () => {
    expect(html("(https://www.bts.gov/t100?!...)")).toContain('href="https://www.bts.gov/t100"');
    expect(html("https://www.bts.gov/t100?!...")).toContain(">https://www.bts.gov/t100</a>?!...");
  });
  it("an address over the length bound stays text: it is never linked cut short", () => {
    const long = "https://example.com/" + "a".repeat(2500);
    expect(html(long)).toBe(`<p dir="auto">${long}</p>`);
    expect(html(`[x](${long})`)).not.toContain("<a ");
    // The tail of the long address is text too: no second address and no bold is read out of it.
    const tail = "https://example.com/" + "a".repeat(2100) + "/https://evil.example/**x**";
    expect(html(`${tail} after`)).toBe(`<p dir="auto">${tail} after</p>`);
    const ok = "https://example.com/" + "a".repeat(1900);
    expect(html(ok + " end")).toContain(`href="${ok}"`);
  });
  it("a long run of punctuation after an address does not slow it down", () => {
    const t0 = performance.now();
    parseInline(("https://a.com/" + ".".repeat(1990) + "a ").repeat(200));
    parseInline("https://a.com/" + "!".repeat(100_000));
    expect(performance.now() - t0).toBeLessThan(1500);
  });
});

describe("markdown is safe", () => {
  const attacks = [
    "<script>alert(1)</script>",
    "<img src=x onerror=alert(1)>",
    "**<svg/onload=alert(1)>**",
    "[x](javascript:alert(1))",
    "[x](JaVaScRiPt:alert(1))",
    "[x](data:text/html,<script>alert(1)</script>)",
    "[x](vbscript:msgbox(1))",
    "[x](http://example.com/plain-http)",
    "[x](//example.com/no-scheme)",
    '[x](https://example.com/" onmouseover="alert(1))',
    "[x]( https://faa.gov@evil.example/ )",
    "[x](https://)",
    "[x](https://example.com/a\tb)",
    "[<img src=x onerror=alert(1)>](https://example.com)",
    "`<iframe src=javascript:alert(1)>`",
    '# <a href="javascript:alert(1)">h</a>',
    "- <style>*{display:none}</style>",
    "javascript:alert(1) http://example.com ftp://example.com",
    "https://example.com/<script>alert(1)</script>",
    "&lt;script&gt; &#x3C;script&#x3E;",
  ];
  it("never emits a tag, an event handler or a non-https address from the text", () => {
    for (const a of attacks) {
      const out = html(a);
      // Only the tags the renderer itself makes may appear; everything from the text is escaped.
      expect(
        out
          .replace(/<\/?(?:p|strong|code|ul|ol|li|h[3-5]|pre|hr)(?: (?:dir|start)="[a-z0-9]+")*\/?>/g, "")
          .replace(/<a href="https:\/\/[^"<>]*" target="_blank" rel="noopener noreferrer"(?: dir="ltr")?>|<\/a>/g, ""),
        a,
      ).not.toMatch(/[<>]/);
      for (const m of out.matchAll(/href="([^"]*)"/g)) expect(m[1], a).toMatch(/^https:\/\/[a-z0-9.-]+\//);
      expect(out, a).not.toMatch(/href="(?!https:)/i);
    }
  });
  it("what became a link points at https://example.com/ and nowhere else", () => {
    // A rejected [text](address) is left as text; a plain https address inside it may still be linked on its own, cut at the first quote or space.
    const linked = attacks.filter((a) => html(a).includes("<a "));
    expect(linked).toEqual([attacks[9], attacks[12], attacks[13], attacks[18]]);
    for (const a of linked)
      expect(
        [...html(a).matchAll(/href="([^"]*)"/g)].map((m) => m[1]),
        a,
      ).toEqual([a === attacks[12] ? "https://example.com/a" : "https://example.com/"]);
    expect(html(attacks[9]!)).toBe(
      '<p dir="auto">[x](<a href="https://example.com/" target="_blank" rel="noopener noreferrer" dir="ltr">https://example.com/</a>&quot; onmouseover=&quot;alert(1))</p>',
    );
    expect(html(attacks[13]!)).toBe(
      '<p dir="auto"><a href="https://example.com/" target="_blank" rel="noopener noreferrer">&lt;img src=x onerror=alert(1)&gt;</a></p>',
    );
    expect(html(attacks[18]!)).toBe(
      '<p dir="auto"><a href="https://example.com/" target="_blank" rel="noopener noreferrer" dir="ltr">https://example.com/</a>&lt;script&gt;alert(1)&lt;/script&gt;</p>',
    );
  });
  it("safeHref takes plain https only", () => {
    expect(safeHref("https://www.faa.gov/x?y=1#z")).toBe("https://www.faa.gov/x?y=1#z");
    for (const bad of [
      "http://a.com",
      "javascript:alert(1)",
      "https://user:pw@a.com/",
      "https://a.com/ b",
      'https://a.com/"',
      " https://a.com",
      "https://a.com/\u0000",
      "data:text/html,x",
      "",
      "https://" + "a".repeat(3000),
    ])
      expect(safeHref(bad), bad).toBeNull();
  });
  it("stays fast on long runs of markers", () => {
    const t0 = performance.now();
    for (const ch of ["**", "[", "`", "](", "https://", "- ", "\n", "# "]) parseMarkdown(ch.repeat(50_000));
    parseInline("[".repeat(50_000) + "](https://a.com)");
    expect(performance.now() - t0).toBeLessThan(2000);
  });
});

describe("block direction", () => {
  it("in a Hebrew answer, a block with Hebrew is right-to-left even when it starts with a code; a block without Hebrew stays left-to-right", () => {
    expect(blockDir("BOS הוא מועמד חזק", "he")).toBe("rtl");
    expect(blockDir("BOS 72, PWM 64", "he")).toBe("ltr");
    expect(html("BOS הוא מועמד\n\n- BGR: ציון 72\n\nnpm run airport", "he")).toBe(
      '<p dir="rtl">BOS הוא מועמד</p><ul dir="rtl"><li>BGR: ציון 72</li></ul><p dir="ltr">npm run airport</p>',
    );
  });
  it("in an English answer the browser decides per block", () => expect(blockDir("שלום", "en")).toBe("auto"));
});
