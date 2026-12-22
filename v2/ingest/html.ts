const named: ReadonlyMap<string, string> = new Map(
  Object.entries({
    nbsp: " ",
    amp: "&",
    lt: "<",
    gt: ">",
    quot: '"',
    apos: "'",
    copy: "(c)",
    reg: "(R)",
    middot: "·",
    bull: "•",
    ndash: "-",
    mdash: "-",
    hellip: "...",
    rsquo: "'",
    lsquo: "'",
    ldquo: '"',
    rdquo: '"',
    shy: "",
    zwj: "",
    zwnj: "",
  }),
);

const invisible = /[\u200b-\u200f\u00ad\u034f\u2060\ufeff]|\p{Surrogate}/gu;

const rawText = new Set(["script", "style", "title"]);
const lineEnds = new Set([
  ..."p div tr li h1 h2 h3 h4 h5 h6 table ul ol section".split(" "),
]);

const tagStart = /<(\/?)([A-Za-z][^\s/<>]*)|<[!?/]/y;
const wholeTag = /<\/?[A-Za-z][^<>]*>/;
const tagOpening = /<(?:\/?[A-Za-z]|!--)/;

const isSpace = (char: string | undefined) => char !== undefined && /\s/.test(char);

/** The first `>` from `from`, or -1 when a `<` or the end comes first. */
function plainEnd(html: string, from: number): number {
  for (let at = from; at < html.length; at++) {
    if (html[at] === ">") return at;
    if (html[at] === "<") return -1;
  }
  return -1;
}

/** The index of the `>` that closes a tag, skipping quoted attribute values; -1 when none does. */
function tagEnd(html: string, from: number): number {
  for (let at = from; at < html.length; at++) {
    const char = html[at];
    if (char === ">") return at;
    if (char === "<") return -1;
    if (char !== "=") continue;
    let value = at + 1;
    while (isSpace(html[value])) value++;
    const quote = html[value];
    if (quote !== '"' && quote !== "'") {
      // An unquoted value runs to a space or `>`. A quote or `=` inside it opens nothing.
      while (value < html.length && !isSpace(html[value]) && !"<>".includes(html[value]!)) value++;
      at = value - 1;
      continue;
    }
    at = html.indexOf(quote, value + 1);
    // A quote that never closes, closes in the middle of a word, or holds a tag's start ran away.
    if (at === -1 || !/[\s/>]/.test(html[at + 1] ?? "") || tagOpening.test(html.slice(value + 1, at)))
      return plainEnd(html, from);
  }
  return -1;
}

/*
 * One forward pass. Email HTML is hostile input on a 10 ms CPU budget, and a regex that
 * scans for a closing mark from every opening mark is quadratic when the mark is missing,
 * so a missing mark is looked for once. A browser lets an open tag, comment or style eat
 * the rest of the page. Here it stays as text: an amount must never vanish in silence.
 */
function stripTags(html: string): string {
  const out: string[] = [];
  const unclosed = new Set<string>();
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open === -1) {
      out.push(html.slice(at));
      break;
    }
    out.push(html.slice(at, open));
    if (html.startsWith("<!--", open) && !unclosed.has("!--")) {
      const end = html.indexOf("-->", open + 2);
      if (end !== -1) {
        out.push(" ");
        at = end + 3;
        continue;
      }
      unclosed.add("!--");
    }
    tagStart.lastIndex = open;
    const tag = tagStart.exec(html);
    const name = tag?.[2]?.toLowerCase();
    // A comment that never closes is no tag either.
    const end =
      !tag || html.startsWith("<!--", open)
        ? -1
        : name === undefined
          ? plainEnd(html, open + 2)
          : tagEnd(html, open + tag[0].length);
    if (!tag || end === -1) {
      // Not a tag. The space keeps what follows from reading as one.
      out.push(tag ? "< " : "<");
      at = open + 1;
      continue;
    }
    at = end + 1;
    const closing = tag[1] === "/";
    if (name === "br") out.push("\n");
    else if (closing && name !== undefined && lineEnds.has(name)) out.push("\n");
    else if (closing && (name === "td" || name === "th")) out.push(" | ");
    else out.push(" ");
    if (!closing && name !== undefined && rawText.has(name) && !unclosed.has(name)) {
      // A style or title that holds a whole tag lost its end and found a later one's.
      const either = name === "script" ? "" : `|${wholeTag.source}`;
      const close = new RegExp(`(</${name}(?=[\\s/>]))${either}`, "gi");
      close.lastIndex = at;
      const found = close.exec(html);
      if (!found) unclosed.add(name);
      if (!found?.[1]) continue;
      const after = tagEnd(html, found.index + found[0].length);
      at = after === -1 ? found.index + found[0].length : after + 1;
    }
  }
  return out.join("");
}

const decode = (text: string) =>
  text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (whole, body: string) => {
    if (body[0] !== "#") return named.get(body.toLowerCase()) ?? whole;
    const code = /^#x/i.test(body) ? parseInt(body.slice(2), 16) : Number(body.slice(1));
    const printable = code > 0 && code < 0x110000 && (code < 0xd800 || code > 0xdfff);
    return printable ? String.fromCodePoint(code) : " ";
  });

const isEdge = (char: string | undefined) => char === " " || char === "|";

function tidy(line: string): string {
  const spaced = line.replace(/[^\S\n]+/g, " ").replace(/\|(?: ?\|)+/g, "|");
  let start = 0;
  let end = spaced.length;
  while (start < end && isEdge(spaced[start])) start++;
  while (end > start && isEdge(spaced[end - 1])) end--;
  return spaced.slice(start, end);
}

/** The text a reader sees: one line per block or row, table cells split by `|`. */
export function htmlToText(html: string): string {
  // Invisible characters go first, so dropping one later cannot join `<` to a tag name.
  return decode(stripTags(html.replace(invisible, "")))
    .replace(invisible, "")
    .split("\n")
    .map(tidy)
    .filter((line) => line !== "")
    .join("\n");
}
