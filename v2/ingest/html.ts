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

const tagStart = /<(\/?)([A-Za-z][^\s/>]*)|<[!?/]/y;

const isSpace = (char: string | undefined) => char !== undefined && /\s/.test(char);

/** The index of the `>` that closes a tag, skipping quoted attribute values; -1 when none does. */
function tagEnd(html: string, from: number): number {
  for (let at = from; at < html.length; at++) {
    const char = html[at];
    if (char === ">") return at;
    if (char !== "=") continue;
    let value = at + 1;
    while (isSpace(html[value])) value++;
    const quote = html[value];
    if (quote !== '"' && quote !== "'") continue;
    at = html.indexOf(quote, value + 1);
    if (at === -1) return -1;
  }
  return -1;
}

/*
 * One forward pass. Email HTML is hostile input on a 10 ms CPU budget, and a regex that
 * scans for a closing mark from every opening mark is quadratic when the mark is missing.
 * Anything left open ends the document, as in a browser.
 */
function stripTags(html: string): string {
  const out: string[] = [];
  let at = 0;
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open === -1) {
      out.push(html.slice(at));
      break;
    }
    out.push(html.slice(at, open));
    if (html.startsWith("<!--", open)) {
      const end = html.indexOf("-->", open + 2);
      if (end === -1) break;
      out.push(" ");
      at = end + 3;
      continue;
    }
    tagStart.lastIndex = open;
    const tag = tagStart.exec(html);
    if (!tag) {
      out.push("<");
      at = open + 1;
      continue;
    }
    const name = tag[2]?.toLowerCase();
    const end =
      name === undefined ? html.indexOf(">", open) : tagEnd(html, open + tag[0].length);
    if (end === -1) break;
    at = end + 1;
    const closing = tag[1] === "/";
    if (name === "br") out.push("\n");
    else if (closing && name !== undefined && lineEnds.has(name)) out.push("\n");
    else if (closing && (name === "td" || name === "th")) out.push(" | ");
    else out.push(" ");
    if (!closing && name !== undefined && rawText.has(name)) {
      const close = new RegExp(`</${name}(?=[\\s/>])`, "gi");
      close.lastIndex = at;
      const found = close.exec(html);
      if (!found) break;
      const after = tagEnd(html, found.index + found[0].length);
      if (after === -1) break;
      at = after + 1;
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
