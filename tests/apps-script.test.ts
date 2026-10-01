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
  getMs = 0,
  postMs = 0,
}: {
  messages?: ReturnType<typeof message>[];
  cursor?: number;
  statuses?: number[];
  held?: boolean;
  getMs?: number;
  postMs?: number;
} = {}) {
  const clock = { now };
  const downloadStarts: number[] = [];
  const downloadCursors: number[] = [];
  const postStarts: number[] = [];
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
      // Gmail compares whole seconds; model the strictest reading of both bounds.
      const after = Number(options.q.match(/\bafter:(\d+)/)![1]);
      const before = Number(options.q.match(/\bbefore:(\d+)/)![1]);
      const matches = messages.filter((entry) => {
        const second = Math.floor(Number(entry.internalDate) / 1000);
        return second > after && second < before;
      });
      const start = Number(options.pageToken ?? 0);
      return {
        messages: matches.slice(start, start + 2).map(({ id }) => ({ id })),
        nextPageToken: start + 2 < matches.length ? String(start + 2) : undefined,
      };
    },
  );
  const get = vi.fn((_user: string, id: string, _options: { format: string }) => {
    downloadStarts.push(clock.now);
    downloadCursors.push(Number(properties.get("SYNC_CURSOR") ?? 0));
    clock.now += getMs;
    return messages.find((entry) => entry.id === id);
  });
  const fetch = vi.fn(
    (
      _url: string,
      _options: {
        payload: string;
        headers: { Authorization: string };
        muteHttpExceptions: boolean;
        followRedirects: boolean;
      },
    ) => {
      postStarts.push(clock.now);
      clock.now += postMs;
      return { getResponseCode: () => statuses.shift() ?? 202 };
    },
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
        return clock.now;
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
    clock,
    downloadStarts,
    downloadCursors,
    postStarts,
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
  test("a backlog crosses windows and resumes within the time budget", () => {
    const day = 24 * 60 * 60 * 1000;
    const messages = Array.from({ length: 240 }, (_, index) =>
      message("backlog-" + index, now - 2 * day + index * 12 * 60 * 1000 + 123),
    );
    const h = harness({
      messages: [...messages].reverse(),
      cursor: now - 120 * day,
      getMs: 1000,
      postMs: 45_000,
    });
    let runs = 0;
    for (; runs < 100; runs++) {
      const runStart = h.clock.now;
      const previousCursor = Number(h.properties.get("SYNC_CURSOR"));
      const downloads = h.downloadStarts.length;
      const posts = h.postStarts.length;
      h.sync();
      expect(h.downloadStarts.slice(downloads).every((time) => time - runStart < 270_000)).toBe(
        true,
      );
      expect(h.postStarts.slice(posts).every((time) => time - runStart < 270_000)).toBe(true);
      expect(Number(h.properties.get("SYNC_CURSOR"))).toBeGreaterThanOrEqual(previousCursor);
      if (runs === 0) {
        expect(h.ids().length).toBeGreaterThan(0);
        expect(h.ids().length).toBeLessThan(messages.length);
      }
      if (Number(h.properties.get("SYNC_CURSOR")) === h.clock.now) break;
    }
    expect(runs).toBeGreaterThan(1);
    expect(runs).toBeLessThan(100);
    expect(h.ids()).toEqual(messages.map(({ id }) => id));
    expect(new Set(h.ids()).size).toBe(messages.length);
    expect(h.properties.get("SYNC_CURSOR")).toBe(String(h.clock.now));
    const windows = h.list.mock.calls
      .filter(([, options]) => options.pageToken === undefined)
      .map(([, options]) => options.q);
    expect(new Set(windows).size).toBeGreaterThan(3);
    expect(
      windows.some((query, index) => {
        const next = windows[index + 1];
        return (
          next &&
          query.match(/after:\d+/)![0] === next.match(/after:\d+/)![0] &&
          Number(next.match(/before:(\d+)/)![1]) < Number(query.match(/before:(\d+)/)![1])
        );
      }),
    ).toBe(true);
    const downloads = h.get.mock.calls.length;
    h.sync();
    expect(h.ids()).toEqual(messages.map(({ id }) => id));
    expect(h.get.mock.calls).toHaveLength(downloads);
    expect(h.lock.releaseLock).toHaveBeenCalledTimes(runs + 2);
  });

  test("cursor 0 crosses empty years to recent mail in fewer than 25 list calls", () => {
    const day = 24 * 60 * 60 * 1000;
    const h = harness({
      cursor: 0,
      messages: [
        message("recent", now - day),
        message("month", now - 28 * day),
        message("week", now - 7 * day),
      ],
    });
    h.sync();
    expect(h.ids()).toEqual(["month", "week", "recent"]);
    expect(h.list.mock.calls.length).toBeLessThan(25);
    expect(h.downloadCursors[0]).toBeGreaterThan(0);
    expect(h.downloadCursors[0]).toBeLessThan(now - 28 * day);
    expect(h.properties.get("SYNC_CURSOR")).toBe(String(now));
    expect(JSON.parse(h.properties.get("FUD_SENT_IDS")!)).toEqual({});
  });

  test("a message in the same second as the window start still syncs", () => {
    const cursor = now - 60 * 60 * 1000 + 300;
    const h = harness({ cursor, messages: [message("edge", cursor - 10 * 60 * 1000 + 400)] });
    h.sync();
    expect(h.ids()).toEqual(["edge"]);
  });

  test("no repeat sends within the overlap, including a late message", () => {
    const messages = [
      message("newer", now - 1000),
      message("older", now - 2000),
      message("too-old", now - 25 * 60 * 60 * 1000),
      message("handled", now - 12 * 60 * 60 * 1000),
    ];
    const h = harness({ messages });
    h.properties.set(
      "FUD_SENT_IDS",
      JSON.stringify({ expired: now - 25 * 60 * 60 * 1000, handled: now - 12 * 60 * 60 * 1000 }),
    );
    h.sync();
    expect(h.ids()).toEqual(["older", "newer"]);
    expect(h.list).toHaveBeenCalledWith("me", {
      q:
        "(from:example.com) after:" +
        (Math.floor((now - 24 * 60 * 60 * 1000 - 10 * 60 * 1000) / 1000) - 1) +
        " before:" +
        (Math.floor(now / 1000) + 1),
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
    expect(h.properties.get("SYNC_CURSOR")).toBe(String(now));
    expect(h.fetch.mock.calls[0][1]).toMatchObject({
      headers: { Authorization: "Bearer test-placeholder" },
      muteHttpExceptions: true,
      followRedirects: false,
    });
    messages.push(message("future", now + 10 * 60 * 1000));
    h.sync();
    expect(h.ids()).toEqual(["late"]);
    h.clock.now += 10 * 60 * 1000 + 1000;
    h.sync();
    expect(h.ids()).toEqual(["late", "future"]);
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
      expect(h.properties.get("SYNC_CURSOR")).toBe(String(now));
    }
    for (const status of [413, 400]) {
      const h = harness({ messages, statuses: [202, status, 202] });
      h.sync();
      expect(h.ids()).toEqual(["first", "second", "third"]);
      expect(h.warn).toHaveBeenCalledWith("Skipping email", "second", "HTTP", status);
      expect(h.properties.get("SYNC_CURSOR")).toBe(String(now));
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
