import { gen, property, type Gen } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { expect, test } from "vitest";
import { maxMailBytes, open, readMime, seal } from "./gmail.ts";

type Charset = "utf-8" | "ISO-8859-1" | "utf-16le";

type Node =
  | { kind: "leaf"; type: string; text: string; charset: Charset; attached: Attached }
  | { kind: "branch"; type: string; children: Node[]; attached: Attached };

type Attached = "no" | "filename" | "disposition";

const encode = (text: string, charset: Charset): Uint8Array => {
  if (charset === "utf-8") return new TextEncoder().encode(text);
  if (charset === "ISO-8859-1") return Uint8Array.from(text, (char) => char.charCodeAt(0));
  const bytes = new Uint8Array(text.length * 2);
  for (let at = 0; at < text.length; at++) {
    bytes[at * 2] = text.charCodeAt(at) & 0xff;
    bytes[at * 2 + 1] = text.charCodeAt(at) >> 8;
  }
  return bytes;
};

const base64url = (bytes: Uint8Array) => Buffer.from(bytes).toString("base64url");

const latin = gen.stringOf(gen.constantFrom("a", "Z", "0", " ", "\n", "é", "ü", "½", "<", '"'), {
  maxLength: 12,
});
const wide = gen.stringOf(gen.constantFrom("a", "R", "p", " ", "é", "€", "漢", "🙂"), {
  maxLength: 12,
});
const attached: Gen<Attached> = gen.constantFrom("no", "no", "no", "no", "filename", "disposition");

const leaf: Gen<Node> = gen.oneOf(
  gen.record({
    kind: gen.constant("leaf" as const),
    type: gen.constantFrom("text/plain", "text/html", "TEXT/HTML", "image/png", "text/calendar"),
    text: latin,
    charset: gen.constantFrom("utf-8", "ISO-8859-1") as Gen<Charset>,
    attached,
  }),
  gen.record({
    kind: gen.constant("leaf" as const),
    type: gen.constantFrom("text/plain", "text/html"),
    text: wide,
    charset: gen.constantFrom("utf-8", "utf-16le") as Gen<Charset>,
    attached,
  }),
);

const tree: Gen<Node> = gen.recursive(
  leaf,
  (child) =>
    gen.record({
      kind: gen.constant("branch" as const),
      type: gen.constantFrom("multipart/mixed", "multipart/alternative", "message/rfc822"),
      children: gen.array(child, { maxLength: 4 }),
      attached,
    }),
  { maxDepth: 4 },
);

function payloadOf(node: Node): unknown {
  const headers = [
    ...(node.kind === "leaf"
      ? [{ name: "Content-Type", value: `${node.type}; charset="${node.charset}"` }]
      : []),
    ...(node.attached === "disposition"
      ? [{ name: "Content-Disposition", value: "Attachment; filename=a.txt" }]
      : []),
  ];
  return {
    mimeType: node.type,
    filename: node.attached === "filename" ? "private.txt" : "",
    headers,
    ...(node.kind === "leaf"
      ? { body: { data: base64url(encode(node.text, node.charset)) } }
      : { body: { size: 0 }, parts: node.children.map(payloadOf) }),
  };
}

/** The first plain and HTML text a reader of the message would see. */
function heldBy(node: Node, found: { text?: string; html?: string } = {}) {
  if (node.attached !== "no") return found;
  if (node.kind === "branch") for (const child of node.children) heldBy(child, found);
  else {
    const type = node.type.toLowerCase();
    const kind = type === "text/plain" ? "text" : type === "text/html" ? "html" : null;
    // A decoder drops a mark at the very start, and none of these texts has one.
    if (kind) found[kind] ??= node.text;
  }
  return found;
}

propTest(
  "gmail: the walk returns exactly the text the message holds",
  property(tree, (message, cx) => {
    const held = heldBy(message);
    cx.collect(held.text !== undefined || held.html !== undefined ? "text" : "no text");
    cx.collect(held.text !== undefined && held.html !== undefined ? "both" : "not both");
    expect(readMime(payloadOf(message))).toEqual(held);
  })
    .cover("text", 40)
    .cover("both", 3),
);

const scalar: Gen<unknown> = gen.oneOf(
  gen.constantFrom(null, true, 1, "", "text/plain", "text/html", "!!!", "%", "a") as Gen<unknown>,
  gen.string({ maxLength: 8 }) as Gen<unknown>,
);
const field = gen.constantFrom(
  "mimeType",
  "filename",
  "headers",
  "body",
  "parts",
  "data",
  "name",
  "value",
);
const anything: Gen<unknown> = gen.recursive(
  scalar,
  (child) =>
    gen.oneOf(
      gen.array(child, { maxLength: 4 }) as Gen<unknown>,
      gen.array(gen.tuple(field, child), { maxLength: 5 }).map(Object.fromEntries) as Gen<unknown>,
    ),
  { maxDepth: 5 },
);
const partLike = gen.record({
  mimeType: gen.oneOf(gen.constantFrom("text/plain", "text/html") as Gen<unknown>, scalar),
  headers: anything,
  body: gen.oneOf(gen.record({ data: scalar }) as Gen<unknown>, anything),
  parts: anything,
});

propTest(
  "gmail: the walk never throws, whatever the payload holds",
  property(gen.oneOf(anything, partLike as Gen<unknown>), (payload) => {
    const body = readMime(payload);
    for (const value of Object.values(body)) expect(typeof value).toBe("string");
  }),
);

test("gmail: the walk ends on parts that hold themselves", () => {
  const loop: { mimeType: string; parts: unknown[] } = { mimeType: "multipart/mixed", parts: [] };
  loop.parts.push(loop, loop);
  expect(readMime(loop)).toEqual({});
});

test("gmail: nesting deeper than any mail does not run out of stack", () => {
  let part: unknown = { mimeType: "text/plain", body: { data: "aGk" } };
  for (let depth = 0; depth < 100_000; depth++) part = { parts: [part] };
  expect(readMime(part)).toEqual({});
});

test("gmail: a body past the cap counts as unreadable", () => {
  const part = (size: number) => ({
    mimeType: "text/plain",
    body: { data: base64url(new Uint8Array(size).fill(97)) },
  });
  expect(readMime(part(maxMailBytes)).text).toHaveLength(maxMailBytes);
  expect(readMime(part(maxMailBytes + 1))).toEqual({});
  // The cap is each part's: a mail that says itself twice is not twice as long.
  const two = readMime({ parts: [part(maxMailBytes), { ...part(maxMailBytes), mimeType: "text/html" }] });
  expect([two.text?.length, two.html?.length]).toEqual([maxMailBytes, maxMailBytes]);
});

const key = Buffer.alloc(32, 7).toString("base64url");

propTest(
  "gmail: a sealed value opens with its own context and no other",
  property(gen.string({ maxLength: 40 }), gen.int({ min: 0, max: 3 }), async (value, other) => {
    const sealed = await seal(key, value, "tokens:alice:c0");
    expect(sealed).not.toContain("alice");
    expect(await open(key, sealed, "tokens:alice:c0")).toBe(value);
    const contexts = ["tokens:bob:c0", "tokens:alice:c1", "state:alice:c0", "tokens:alice:c0 "];
    await expect(open(key, sealed, contexts[other]!)).rejects.toThrow();
  }),
);
