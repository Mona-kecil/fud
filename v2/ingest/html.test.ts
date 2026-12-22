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
    "<span title='SECRET > <b>'></span>",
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
        gen.constantFrom("", ' class="a>b"', " data-x='</div>'", " hidden"),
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
