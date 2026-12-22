import { gen, property, type Gen } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { describe, expect, test } from "vitest";
import { htmlToText } from "./html.ts";

describe("htmlToText", () => {
  test("rows become lines and cells are split", () => {
    expect(
      htmlToText(
        "<table><tr><td>Nominal</td><td>Rp&nbsp;49.500,00</td></tr><tr><td>Toko</td><td></td><td>A &amp; B</td></tr></table>",
      ),
    ).toBe("Nominal | Rp 49.500,00\nToko | A & B");
  });

  test("a bare `<` is text", () => {
    expect(htmlToText("saldo < Rp5 <3")).toBe("saldo < Rp5 <3");
  });

  test.each([
    ["<a href=http://x?a=1&b='oops>Rp 5.000</a><p>Total</p>", "Rp 5.000 Total"],
    ['<a href=x?q=="y>Rp 5.000</a>', "Rp 5.000"],
    ["<p>Total <Rp 50.000</p><p>lunas</p>", "Total < Rp 50.000\nlunas"],
    ["<p>Total</p> <Rp 50.000", "Total\n< Rp 50.000"],
    ['<a title="oops>Rp 5.000</a><p>lunas</p>', "Rp 5.000 lunas"],
    ['<a title="oops>Rp 5.000</a> <p class="x">lunas</p>', "Rp 5.000 lunas"],
    ["<!-- oops <p>Rp 5.000</p>", "< !-- oops Rp 5.000"],
    ["<style>Rp 5.000 <p>lunas</p>", "Rp 5.000 lunas"],
    ["<p>Rp 5.000</p><! oops <p>lunas</p>", "Rp 5.000\n< ! oops\nlunas"],
    ["<p>Rp 5.000</p></p <p>lunas</p>", "Rp 5.000\n< /p\nlunas"],
    ["<script>x</script <p>Rp 5.000</p>", "Rp 5.000"],
    // A quoted value that holds a whole tag ran away with the rows after it.
    ['<a title="oops><td>Total</td><td>Rp 50.000</td><a href="/help">', "Total | Rp 50.000"],
    ["<style>oops <p>Rp 5.000</p><style>a{}</style><p>lunas</p>", "oops Rp 5.000\nlunas"],
    ["<title>Struk <p>Rp 5.000</p></title>", "Struk Rp 5.000"],
    // A quoted value that holds the start of a tag ran away too.
    ['<a title="oops>Total Rp 50.000 <a href="/help">click</a>', "Total Rp 50.000 click"],
  ])("one malformed tag loses no text: %j", (html, text) => {
    expect(htmlToText(html).replaceAll("\n", " ")).toBe(text.replaceAll("\n", " "));
  });

  test("a sloppy but whole tag stays a tag", () => {
    expect(htmlToText('<td style="a"width="1">Rp 5</td><a href=x>y</a>')).toBe("Rp 5 | y");
  });

  test("an entity named like an object member stays as written", () => {
    expect(htmlToText("a &constructor; b &toString; c")).toBe("a &constructor; b &toString; c");
  });

  test.each([
    "<",
    "<!--",
    "<a ",
    "<a =",
    '<a ="',
    "<!",
    "</",
    "<?",
    "<a",
    "<a='",
    '<a="x',
    "<a =x",
    "<a href=",
    "<!-->",
    "<!--<",
    "<style>",
    "<title>",
    "<script></script",
    '<a x="<b>" ',
    "<style><b>",
    "<title><b></b>",
    "<style></b ",
    "<a x=\">",
    "a<",
    "<script>",
    "<br>",
    "<td> | </td>",
    "</p>",
    "&a",
    "&",
    "| ",
    " \u2000|",
    "x\u2000",
    "\u200b",
  ])("256 KB of %j takes well under a second", (unit) => {
    const html = unit.repeat((256 * 1024) / unit.length);
    const started = performance.now();
    htmlToText(html);
    expect(performance.now() - started).toBeLessThan(500);
  });
});

type Node = { markup: string; words: number };

const word: Gen<Node> = gen.constant({ markup: "w", words: 1 });
const hidden: Gen<Node> = gen
  .constantFrom(
    "<script>var x = 'SECRET</div><b>';</script>",
    "<SCRIPT type=a>SECRET</SCRIPT >",
    "<style>.SECRET > a { color: red }</style>",
    "<title>SECRET</title>",
    "<!-- SECRET <p> -->",
    "<!-->",
    '<img alt="SECRET > tail" src=x>',
    "<span title='SECRET > 2 < 3'></span>",
    "<!DOCTYPE SECRET>",
    "<br/>",
  )
  .map((markup) => ({ markup, words: 0 }));

const tree = gen.recursive(
  gen.frequency([
    [3, word],
    [1, hidden],
  ]),
  (child) =>
    gen
      .tuple(
        gen.constantFrom("div", "p", "td", "tr", "table", "span", "b", "li", "H2"),
        gen.constantFrom("", ' class="a>b"', " data-x='> 2 < 3'", " hidden"),
        gen.array(child, { maxLength: 4 }),
      )
      .map(([tag, attribute, children]) => ({
        markup: `<${tag}${attribute}>${children.map((node) => node.markup).join("")}</${tag}>`,
        words: children.reduce((sum, node) => sum + node.words, 0),
      })),
  { maxDepth: 4 },
);

propTest(
  "html: every word a reader sees comes out once, in order, and no markup, script or style does",
  { maxRuns: 500 },
  property(gen.array(tree, { minLength: 1, maxLength: 6 }), (nodes, cx) => {
    // Number the words in document order, so a swap or a repeat shows.
    let next = 0;
    const html = nodes
      .map((node) => node.markup)
      .join("")
      .replace(/>w(?=<)|^w/g, (found) => `${found.slice(0, -1)}w${next++} `);
    const expected = Array.from({ length: next }, (_, i) => `w${i}`);
    cx.collect(next > 2 ? "several words" : "few words");
    const text = htmlToText(html);
    expect(text, html).not.toMatch(/SECRET|<|>/);
    expect(text.match(/w\d+/g) ?? [], html).toEqual(expected);
  }).cover("several words", 20),
);

const soup = gen
  .array(
    gen.oneOf(
      gen.string({ maxLength: 3, charset: "unicode" }),
      gen.constantFrom(
        "<",
        ">",
        "/",
        "!",
        "?",
        "-",
        "=",
        '"',
        "'",
        " ",
        "\n",
        "|",
        "a",
        "b",
        "script",
        "style",
        "br",
        "td",
        "<!--",
        "-->",
        "\u200b",
        "\ud800",
        "\udc00",
        "<p>",
      ),
    ),
    { maxLength: 30 },
  )
  .map((parts) => parts.join(""));

propTest(
  "html: any string yields tidy, well-formed text with no tag in it",
  { maxRuns: 2000 },
  property(soup, (input, cx) => {
    const html = input.replaceAll("&", "");
    const text = htmlToText(html);
    cx.collect(text.includes("<") ? "keeps a bare <" : "no <");
    expect(text, html).not.toMatch(/<[A-Za-z!?/]/);
    expect(text, html).not.toMatch(/\p{Surrogate}/u);
    for (const line of text === "" ? [] : text.split("\n")) {
      expect(line, html).toMatch(/^[^\s|](.*[^\s|])?$/);
    }
  }).cover("keeps a bare <", 5),
);

const reference = gen.oneOf(
  gen.int({ min: 0, max: 0x10ffff + 10 }).map((code) => `&#${code};`),
  gen.int({ min: 0, max: 0x10ffff + 10 }).map((code) => `&#x${code.toString(16)};`),
  gen.constantFrom("&", "&;", "&#;", "&#x;", "&amp", "&constructor;", "&__proto__;", "&LT;"),
);

propTest(
  "html: any character reference decodes to well-formed text without a throw",
  { maxRuns: 500 },
  property(gen.array(reference, { maxLength: 8 }), (references) => {
    const text = htmlToText(references.join("x"));
    expect(text).not.toMatch(/\p{Surrogate}/u);
    expect(text).not.toContain("native code");
  }),
);

const broken = gen
  .array(
    gen.constantFrom(
      "<",
      ">",
      "/",
      "!",
      "=",
      '"',
      "'",
      " ",
      "a",
      "p",
      "href",
      "<a ",
      "<p>",
      "</p>",
      "<!--",
      "<style>",
      "<script>",
      "<!",
    ),
    { maxLength: 10 },
  )
  .map((parts) => parts.join(""));

propTest(
  "html: a word between two well-formed tags survives any malformed markup before it",
  { maxRuns: 3000 },
  property(broken, broken, (head, tail, cx) => {
    const html = `${head}<b></b>KEEP<b></b>${tail}`;
    cx.collect(head.includes("<") ? "a tag before" : "none before");
    // A whole comment, style or quoted value may hide it, as it would from a reader.
    cx.assume(!(head.includes("<!--") && tail.includes("-->")));
    cx.assume(![...`"'`].some((quote) => head.includes(quote) && tail.includes(quote)));
    cx.assume(!/<(?:style|script)>/.test(head) || !/<\/(?:style|script)/.test(tail));
    expect(htmlToText(html), html).toContain("KEEP");
  }).cover("a tag before", 30),
);
