// `Gmail` over Google's HTTP API. It reads with `gmail.readonly` and never writes.
import { Clock, Effect, Schema, type Context, type Duration } from "effect";
import {
  CurrentOwner,
  GmailPageExpired,
  GmailReconnect,
  GmailTokenRefused,
  GmailUnavailable,
  MailGone,
  type Gmail,
  type MailBody,
} from "../core/services.ts";

export type GoogleFetch = (url: string, init: RequestInit) => Promise<Response>;

/** A larger message is never fetched, and a larger body counts as unreadable. */
export const maxMailBytes = 256 * 1024;

/** Ids to a page. A job reads at most one of them. */
export const pageIds = 100;

const api = "https://gmail.googleapis.com/gmail/v1/users/me";
const tokenUrl = "https://oauth2.googleapis.com/token";
const scope = "https://www.googleapis.com/auth/gmail.readonly";

const unavailable = (reason: GmailUnavailable["reason"], httpStatus: number | null = null) =>
  new GmailUnavailable({ reason, httpStatus });

// --- Tokens, sealed as V1 seals them: V1's connections carry over.

export const tokensContext = (ownerId: string, connectionId: string) =>
  `tokens:${ownerId}:${connectionId}`;

const base64url = (bytes: Uint8Array) => {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
};

/** Throws on what is not base64. */
function fromBase64url(value: string) {
  const binary = atob(value.replace(/-/g, "+").replace(/_/g, "/"));
  const bytes = new Uint8Array(binary.length);
  for (let at = 0; at < binary.length; at++) bytes[at] = binary.charCodeAt(at);
  return bytes;
}

async function aesKey(encryptionKey: string) {
  const bytes = fromBase64url(encryptionKey);
  if (bytes.byteLength !== 32) throw new Error("the token key is not 32 bytes");
  return crypto.subtle.importKey("raw", bytes, "AES-GCM", false, ["encrypt", "decrypt"]);
}

export async function seal(encryptionKey: string, value: string, context: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(context) },
    await aesKey(encryptionKey),
    new TextEncoder().encode(value),
  );
  return `v1.${base64url(iv)}.${base64url(new Uint8Array(encrypted))}`;
}

/** Rejects when the value, the key or the context is wrong. */
export async function open(encryptionKey: string, value: string, context: string) {
  const [version, iv, encrypted, extra] = value.split(".");
  if (version !== "v1" || !iv || !encrypted || extra !== undefined)
    throw new Error("not a sealed value");
  const decrypted = await crypto.subtle.decrypt(
    { name: "AES-GCM", iv: fromBase64url(iv), additionalData: new TextEncoder().encode(context) },
    await aesKey(encryptionKey),
    fromBase64url(encrypted),
  );
  return new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(decrypted);
}

const Tokens = Schema.Struct({
  accessToken: Schema.String,
  refreshToken: Schema.NonEmptyString,
  expiresAt: Schema.Number,
});
const decodeTokens = Schema.decodeUnknownOption(Schema.fromJsonString(Tokens));

const Refreshed = Schema.Struct({
  access_token: Schema.NonEmptyString,
  expires_in: Schema.Number,
  refresh_token: Schema.optionalKey(Schema.NonEmptyString),
  scope: Schema.optionalKey(Schema.String),
});
const decodeRefreshed = Schema.decodeUnknownOption(Schema.fromJsonString(Refreshed));

const Refusal = Schema.Struct({ error: Schema.String });
const decodeRefusal = Schema.decodeUnknownOption(Schema.fromJsonString(Refusal));

// --- Answers

const MessageId = Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,128}$/));

const List = Schema.Struct({
  messages: Schema.optionalKey(Schema.Array(Schema.Struct({ id: MessageId }))),
  nextPageToken: Schema.optionalKey(Schema.String),
});
const decodeList = Schema.decodeUnknownOption(Schema.fromJsonString(List));

const Metadata = Schema.Struct({
  internalDate: Schema.String.check(Schema.isPattern(/^\d{1,15}$/)),
  sizeEstimate: Schema.optionalKey(Schema.Int),
  labelIds: Schema.optionalKey(Schema.Array(Schema.String)),
  payload: Schema.optionalKey(
    Schema.Struct({
      headers: Schema.optionalKey(
        Schema.Array(Schema.Struct({ name: Schema.String, value: Schema.String })),
      ),
    }),
  ),
});
const decodeMetadata = Schema.decodeUnknownOption(Schema.fromJsonString(Metadata));

const Forbidden = Schema.Struct({
  error: Schema.Struct({
    errors: Schema.Array(Schema.Struct({ reason: Schema.String })),
  }),
});
const decodeForbidden = Schema.decodeUnknownOption(Schema.fromJsonString(Forbidden));

/** The reasons of a 403 that a new sign-in mends. The rest are limits. */
const denied = new Set(["insufficientPermissions", "authError"]);

// --- The MIME walk

type Part = {
  readonly mimeType?: unknown;
  readonly filename?: unknown;
  readonly headers?: unknown;
  readonly body?: unknown;
  readonly parts?: unknown;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

const maxParts = 500;

function headerOf(part: Part, name: string): string {
  if (!Array.isArray(part.headers)) return "";
  for (const header of part.headers)
    if (
      isRecord(header) &&
      typeof header["name"] === "string" &&
      typeof header["value"] === "string" &&
      header["name"].toLowerCase() === name
    )
      return header["value"];
  return "";
}

/** A wrong or unknown charset costs some letters and keeps the figures. */
function decoderFor(contentType: string) {
  const label = /charset\s*=\s*"?([^\s;"]+)/i.exec(contentType)?.[1];
  try {
    return new TextDecoder(label ?? "utf-8");
  } catch {
    return new TextDecoder();
  }
}

/**
 * The first plain and the first HTML part of a message payload, attachments left out. Empty
 * when one is past the cap. It never throws, whatever the payload holds.
 */
export function readMime(payload: unknown): MailBody {
  const body: { text?: string; html?: string } = {};
  // A stack, not recursion: nesting is the sender's to choose.
  const waiting: unknown[] = [payload];
  let seen = 0;
  while (waiting.length && seen < maxParts) {
    const next = waiting.pop();
    seen++;
    if (!isRecord(next)) continue;
    const part = next as Part;
    if (typeof part.filename === "string" && part.filename !== "") continue;
    if (/^\s*attachment\b/i.test(headerOf(part, "content-disposition"))) continue;
    const mimeType = typeof part.mimeType === "string" ? part.mimeType.toLowerCase() : "";
    if (Array.isArray(part.parts)) {
      // Last first, so the stack gives them back in order.
      for (let at = Math.min(part.parts.length, maxParts) - 1; at >= 0; at--)
        waiting.push(part.parts[at]);
      continue;
    }
    const kind = mimeType === "text/plain" ? "text" : mimeType === "text/html" ? "html" : null;
    if (!kind || body[kind] !== undefined || !isRecord(part.body)) continue;
    const data = part.body["data"];
    if (typeof data !== "string") continue;
    // Base64 is a third longer than what it holds.
    if (data.length > (maxMailBytes * 4) / 3 + 4) return {};
    let bytes: Uint8Array;
    try {
      bytes = fromBase64url(data);
    } catch {
      continue;
    }
    if (bytes.byteLength > maxMailBytes) return {};
    body[kind] = decoderFor(headerOf(part, "content-type")).decode(bytes);
  }
  return body;
}

// --- HTTP

/** The body as text, or null once it passes the limit. */
async function bounded(response: Response, limit: number): Promise<string | null> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > limit) {
      await reader.cancel();
      return null;
    }
    text += decoder.decode(value, { stream: true });
  }
}

type Reply = { readonly status: number; readonly body: string | null };

export function googleGmail(options: {
  readonly fetch: GoogleFetch;
  readonly clientId: string;
  readonly clientSecret: string;
  /** base64url of 32 bytes, V1's `TOKEN_ENCRYPTION_KEY`. */
  readonly encryptionKey: string;
  readonly timeout?: Duration.Input;
}): Context.Service.Shape<typeof Gmail> {
  // The cause is dropped: a fetch error can quote its URL, and the URL holds the search.
  const call = (url: string, init: RequestInit, limit: number) =>
    Effect.tryPromise({
      try: async (signal): Promise<Reply> => {
        const response = await options.fetch(url, { ...init, signal });
        return { status: response.status, body: await bounded(response, limit) };
      },
      catch: () => unavailable("network"),
    }).pipe(
      Effect.timeoutOrElse({
        duration: options.timeout ?? "15 seconds",
        orElse: () => Effect.fail(unavailable("timeout")),
      }),
    );

  /** A 200 or a 204, or what the status means. 404 and 400 are left to the caller. */
  const get = (token: string, url: string, limit: number) =>
    Effect.gen(function* () {
      const reply = yield* call(url, { headers: { Authorization: `Bearer ${token}` } }, limit);
      if (reply.status === 401) return yield* new GmailTokenRefused();
      if (reply.status === 403) {
        const failure = decodeForbidden(reply.body);
        if (
          failure._tag === "Some" &&
          failure.value.error.errors.some(({ reason }) => denied.has(reason))
        )
          return yield* new GmailReconnect();
      }
      return reply;
    });

  const failed = (reply: Reply) => Effect.fail(unavailable("http", reply.status));
  const garbled = (reply: Reply) => Effect.fail(unavailable("badResponse", reply.status));

  const messageUrl = (id: string, query: string) =>
    `${api}/messages/${encodeURIComponent(id)}?${query}`;

  const refresh = (refreshToken: string) =>
    Effect.gen(function* () {
      const reply = yield* call(
        tokenUrl,
        {
          method: "POST",
          headers: { "Content-Type": "application/x-www-form-urlencoded" },
          body: new URLSearchParams({
            client_id: options.clientId,
            client_secret: options.clientSecret,
            grant_type: "refresh_token",
            refresh_token: refreshToken,
          }).toString(),
        },
        32 * 1024,
      );
      if (reply.status !== 200) {
        const refusal = decodeRefusal(reply.body);
        if (refusal._tag === "Some" && refusal.value.error === "invalid_grant")
          return yield* new GmailReconnect();
        return yield* failed(reply);
      }
      const answer = decodeRefreshed(reply.body);
      if (answer._tag === "None") return yield* garbled(reply);
      const granted = answer.value.scope;
      if (granted !== undefined && !granted.split(" ").includes(scope))
        return yield* new GmailReconnect();
      return answer.value;
    });

  return {
    authorize: (sealed, connectionId, stale) =>
      Effect.gen(function* () {
        const { id: ownerId } = yield* CurrentOwner;
        const context = tokensContext(ownerId, connectionId);
        // A wrong key must not send every Owner back to Google: a right one mends it.
        const text = yield* Effect.tryPromise({
          try: () => open(options.encryptionKey, sealed, context),
          catch: () => unavailable("tokens"),
        });
        const tokens = decodeTokens(text);
        if (tokens._tag === "None") return yield* new GmailReconnect();
        const now = yield* Clock.currentTimeMillis;
        const { accessToken, refreshToken, expiresAt } = tokens.value;
        if (expiresAt > now + 60_000 && accessToken !== stale)
          return { token: accessToken, sealed: null };
        const next = yield* refresh(refreshToken);
        const kept = {
          accessToken: next.access_token,
          refreshToken: next.refresh_token ?? refreshToken,
          expiresAt: now + next.expires_in * 1000,
        };
        const resealed = yield* Effect.tryPromise({
          try: () => seal(options.encryptionKey, JSON.stringify(kept), context),
          catch: () => unavailable("tokens"),
        });
        return { token: kept.accessToken, sealed: resealed };
      }),

    list: (token, query, pageToken) =>
      Effect.gen(function* () {
        const url = new URL(`${api}/messages`);
        url.searchParams.set("q", query);
        url.searchParams.set("maxResults", String(pageIds));
        url.searchParams.set("includeSpamTrash", "false");
        url.searchParams.set("fields", "messages(id),nextPageToken");
        if (pageToken !== null) url.searchParams.set("pageToken", pageToken);
        const reply = yield* get(token, url.toString(), 256 * 1024);
        // Gmail can send no body for an empty search.
        if (reply.status === 204 || (reply.status === 200 && reply.body === ""))
          return { ids: [], next: null };
        if (reply.status === 400 && pageToken !== null) return yield* new GmailPageExpired();
        if (reply.status !== 200) return yield* failed(reply);
        const page = decodeList(reply.body);
        if (page._tag === "None") return yield* garbled(reply);
        return {
          ids: [...new Set((page.value.messages ?? []).map(({ id }) => id))],
          next: page.value.nextPageToken ?? null,
        };
      }),

    headers: (token, id) =>
      Effect.gen(function* () {
        const query = new URLSearchParams({
          format: "metadata",
          fields: "internalDate,sizeEstimate,labelIds,payload/headers",
        });
        for (const name of ["From", "Subject", "Authentication-Results"])
          query.append("metadataHeaders", name);
        const reply = yield* get(token, messageUrl(id, query.toString()), 256 * 1024);
        if (reply.status === 404) return yield* new MailGone();
        if (reply.status !== 200) return yield* failed(reply);
        const message = decodeMetadata(reply.body);
        if (message._tag === "None") return yield* garbled(reply);
        const { internalDate, sizeEstimate, labelIds, payload } = message.value;
        return {
          receivedAt: Number(internalDate),
          size: sizeEstimate ?? 0,
          labels: labelIds ?? [],
          headers: (payload?.headers ?? []).map(({ name, value }) => ({
            name: name.toLowerCase(),
            value,
          })),
        };
      }),

    body: (token, id) =>
      Effect.gen(function* () {
        const reply = yield* get(
          token,
          messageUrl(id, "format=full&fields=payload"),
          4 * maxMailBytes,
        );
        if (reply.status === 404) return yield* new MailGone();
        if (reply.status !== 200) return yield* failed(reply);
        if (reply.body === null) return {};
        let message: unknown;
        try {
          message = JSON.parse(reply.body);
        } catch {
          return yield* garbled(reply);
        }
        return isRecord(message) ? readMime(message["payload"]) : yield* garbled(reply);
      }),
  };
}
