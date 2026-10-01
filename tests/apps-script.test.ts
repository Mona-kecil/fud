// @vitest-environment node
import { readFileSync } from "node:fs";
import { createContext, runInContext } from "node:vm";
import { describe, expect, test, vi } from "vitest";

const source = readFileSync(new URL("../apps-script/Code.js", import.meta.url), "utf8");
const now = 1_790_000_000_000;
type Part = {
  mimeType: string;
  filename?: string;
  headers?: { name: string; value: string }[];
  body?: { data?: string | number[]; attachmentId?: string };
  parts?: Part[];
};
function message(
  id: string,
  time: number,
  part: Part = { mimeType: "text/plain", body: { data: "cGxhaW4" } },
) {
  return {
    id,
    internalDate: String(time),
    payload: {
      ...part,
      headers: [
        { name: "fRoM", value: "notification@example.com" },
        { name: "SUBJECT", value: "Test" },
        ...(part.headers ?? []),
      ],
    },
  };
}
function harness({
  messages = [] as ReturnType<typeof message>[],
  cursor,
  statuses = [] as number[],
  held = false,
}: {
  messages?: ReturnType<typeof message>[];
  cursor?: number;
  statuses?: number[];
  held?: boolean;
} = {}) {
  const properties = new Map<string, string>([
    ["FUD_ENDPOINT", "https://example.convex.site/inbound/email"],
    ["FUD_SECRET", "test-placeholder"],
    ["GMAIL_QUERY", "from:example.com"],
  ]);
  if (cursor !== undefined) properties.set("SYNC_CURSOR", String(cursor));
  const lock = { tryLock: vi.fn(() => !held), releaseLock: vi.fn() };
  // Short pages catch code that stops at maxResults instead of nextPageToken.
  const list = vi.fn(
    (_user: string, options: { q: string; maxResults: number; pageToken?: string }) => {
      const start = Number(options.pageToken ?? 0);
      return {
        messages: messages.slice(start, start + 2).map(({ id }) => ({ id })),
        nextPageToken: start + 2 < messages.length ? String(start + 2) : undefined,
      };
    },
  );
  const get = vi.fn((_user: string, id: string, _options: { format: string }) =>
    messages.find((entry) => entry.id === id),
  );
  const fetch = vi.fn(
    (
      _url: string,
      _options: {
        payload: string;
        headers: { Authorization: string };
        muteHttpExceptions: boolean;
        followRedirects: boolean;
      },
    ) => ({ getResponseCode: () => statuses.shift() ?? 202 }),
  );
  const decode = vi.fn((data: string) => Array.from(Buffer.from(data, "base64url")));
  const blob = vi.fn((data: string | number[]) => {
    const bytes = typeof data === "string" ? Buffer.from(data, "utf8") : Buffer.from(data);
    return {
      getBytes: () => Array.from(bytes),
      getDataAsString: (charset: string) => new TextDecoder(charset).decode(bytes),
    };
  });
  const warn = vi.fn();
  const context = createContext({
    Date: class extends Date {
      static now() {
        return now;
      }
    },
    console: { warn },
    PropertiesService: {
      getScriptProperties: () => ({
        getProperty: (key: string) => properties.get(key) ?? null,
        setProperty: (key: string, value: string) => properties.set(key, value),
      }),
    },
    LockService: { getScriptLock: () => lock },
    Gmail: { Users: { Messages: { list, get } } },
    Utilities: { base64DecodeWebSafe: decode, newBlob: blob },
    UrlFetchApp: { fetch },
  });
  runInContext(source, context);
  return {
    properties,
    lock,
    list,
    get,
    fetch,
    decode,
    blob,
    warn,
    ids: () => fetch.mock.calls.map((call) => JSON.parse(call[1].payload).gmailMessageId),
    sync: () => runInContext("syncEmails()", context),
  };
}

describe("Gmail Sync in Apps Script V8", () => {
  test("no repeat sends within the overlap, including a late message", () => {
    const messages = [
      message("newer", now - 1000),
      message("older", now - 2000),
      message("too-old", now - 25 * 60 * 60 * 1000),
    ];
    const h = harness({ messages });
    h.properties.set("FUD_SENT_IDS", JSON.stringify({ expired: now - 25 * 60 * 60 * 1000 }));
    h.sync();
    expect(h.ids()).toEqual(["older", "newer"]);
    expect(h.list).toHaveBeenCalledWith("me", {
      q:
        "(from:example.com) after:" +
        Math.floor((now - 24 * 60 * 60 * 1000 - 10 * 60 * 1000) / 1000),
      maxResults: 100,
      pageToken: undefined,
    });
    expect(h.list).toHaveBeenCalledWith("me", expect.objectContaining({ pageToken: "2" }));
    expect(h.get).toHaveBeenCalledWith("me", "older", { format: "full" });
    expect(JSON.parse(h.properties.get("FUD_SENT_IDS")!)).toEqual({
      older: now - 2000,
      newer: now - 1000,
    });
    h.fetch.mockClear();
    h.sync();
    h.sync();
    expect(h.ids()).toEqual([]);
    messages.push(message("late", now - 3000));
    h.sync();
    h.sync();
    expect(h.ids()).toEqual(["late"]);
    expect(h.properties.get("SYNC_CURSOR")).toBe(String(now - 1000));
    expect(h.fetch.mock.calls[0][1]).toMatchObject({
      headers: { Authorization: "Bearer test-placeholder" },
      muteHttpExceptions: true,
      followRedirects: false,
    });
    messages.push(message("future", now + 10 * 60 * 1000));
    h.sync();
    expect(JSON.parse(h.properties.get("FUD_SENT_IDS")!)).toEqual({ future: now + 10 * 60 * 1000 });
  });

  test("stop at transient failure; skip permanent rejection and continue", () => {
    const messages = [
      message("third", now - 1000),
      message("second", now - 2000),
      message("first", now - 3000),
    ];
    for (const status of [500, 401, 429]) {
      const h = harness({ messages, statuses: [202, status] });
      h.sync();
      expect(h.ids()).toEqual(["first", "second"]);
      expect(h.properties.get("SYNC_CURSOR")).toBe(String(now - 3000));
      expect(JSON.parse(h.properties.get("FUD_SENT_IDS")!)).toEqual({ first: now - 3000 });
      h.fetch.mockClear();
      h.sync();
      expect(h.ids()).toEqual(["second", "third"]);
      expect(h.properties.get("SYNC_CURSOR")).toBe(String(now - 1000));
    }
    for (const status of [413, 400]) {
      const h = harness({ messages, statuses: [202, status, 202] });
      h.sync();
      expect(h.ids()).toEqual(["first", "second", "third"]);
      expect(h.warn).toHaveBeenCalledWith("Skipping email", "second", "HTTP", status);
      expect(h.properties.get("SYNC_CURSOR")).toBe(String(now - 1000));
      expect(JSON.parse(h.properties.get("FUD_SENT_IDS")!)).toHaveProperty("second", now - 2000);
      h.fetch.mockClear();
      h.sync();
      expect(h.ids()).toEqual([]);
    }
    const h = harness({ messages });
    h.fetch
      .mockImplementationOnce(() => ({ getResponseCode: () => 202 }))
      .mockImplementationOnce(() => {
        throw new Error("Network failure");
      });
    expect(h.sync).toThrow("Network failure");
    expect(h.properties.get("SYNC_CURSOR")).toBe(String(now - 3000));
    expect(h.lock.releaseLock).toHaveBeenCalledOnce();
    h.fetch.mockClear();
    h.sync();
    expect(h.ids()).toEqual(["second", "third"]);
  });

  test("body decoding handles nested parts, attachments, charsets, strings and bytes", () => {
    for (const asBytes of [false, true]) {
      const encode = (bytes: Buffer) =>
        asBytes
          ? Array.from(bytes, (byte) => (byte > 127 ? byte - 256 : byte))
          : bytes.toString("base64url");
      const h = harness({
        messages: [
          message("nested", now, {
            mimeType: "multipart/mixed",
            parts: [
              { mimeType: "text/plain", filename: "receipt.txt", body: { data: "YXR0YWNobWVudA" } },
              {
                mimeType: "text/html",
                body: { attachmentId: "attachment", data: "YXR0YWNobWVudA" },
              },
              {
                mimeType: "multipart/alternative",
                parts: [
                  {
                    mimeType: "text/plain",
                    headers: [{ name: "content-TYPE", value: 'text/plain; charset="ISO-8859-1"' }],
                    body: { data: encode(Buffer.from("café", "latin1")) },
                  },
                  {
                    mimeType: "text/html",
                    body: { data: encode(Buffer.from("<p>Rp 50.000 ☕</p>")) },
                  },
                  { mimeType: "text/plain", body: { data: "aWdub3JlZA" } },
                ],
              },
            ],
          }),
        ],
      });
      h.sync();
      expect(JSON.parse(h.fetch.mock.calls[0][1].payload)).toEqual({
        gmailMessageId: "nested",
        from: "notification@example.com",
        subject: "Test",
        receivedAt: now,
        text: "café",
        html: "<p>Rp 50.000 ☕</p>",
      });
      expect(h.decode).toHaveBeenCalledTimes(asBytes ? 0 : 2);
    }
    // JSON escapes and UTF-8 bytes both count against the HTTP limit.
    const h = harness({
      messages: [
        message("large", now, {
          mimeType: "multipart/alternative",
          parts: [
            {
              mimeType: "text/plain",
              body: { data: Buffer.from('☕😀"\n'.repeat(30_000)).toString("base64url") },
            },
            {
              mimeType: "text/html",
              body: { data: Buffer.from("<p>html</p>".repeat(30_000)).toString("base64url") },
            },
          ],
        }),
      ],
    });
    h.sync();
    const body = h.fetch.mock.calls[0][1].payload;
    expect(Buffer.byteLength(body)).toBeLessThanOrEqual(250 * 1024);
    expect(JSON.parse(body)).not.toHaveProperty("html");
    expect(JSON.parse(body).text.length).toBeGreaterThan(0);
    expect(JSON.parse(body).text).not.toMatch(/[\uD800-\uDBFF]$/);
    expect(h.warn).toHaveBeenCalledTimes(2);
  });

  test("a held lock posts nothing and changes no property", () => {
    const h = harness({ held: true, cursor: now, messages: [message("email", now)] });
    h.properties.set("FUD_SENT_IDS", JSON.stringify({ earlier: now - 1000 }));
    const before = new Map(h.properties);
    h.sync();
    expect(h.fetch).not.toHaveBeenCalled();
    expect(h.list).not.toHaveBeenCalled();
    expect(h.get).not.toHaveBeenCalled();
    expect(h.lock.tryLock).toHaveBeenCalledWith(0);
    expect(h.lock.releaseLock).not.toHaveBeenCalled();
    expect(h.properties).toEqual(before);
  });
});
