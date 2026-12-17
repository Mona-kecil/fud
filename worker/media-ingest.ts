import { mediaSpec } from "../domain/ingestion";
import { jakartaDate, validateToday } from "../domain/spendingRules";
import { extractWithGemini } from "./ai-extract";
import type { Env } from "./env";
import { HttpError } from "./errors";
import { GroupChanges } from "./group-changes";
import { Ingestion } from "./ingestion";
import { Ledger } from "./ledger";
import type { McpOwner } from "./mcp-auth";
import { resolveGroupSuggestion } from "./payee-ai";

async function readBoundedBytes(request: Request, maxBytes: number): Promise<Uint8Array> {
  const reader = request.body?.getReader();
  if (!reader) throw new HttpError(400, "Missing media upload body.");
  const chunks: Uint8Array[] = [];
  let size = 0;
  try {
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      size += value.byteLength;
      if (size > maxBytes) {
        await reader.cancel();
        throw new HttpError(413, "Media file exceeds the 10 MiB limit.");
      }
      chunks.push(value);
    }
    if (size === 0) throw new HttpError(400, "Media file is empty.");
    const bytes = new Uint8Array(size);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return bytes;
  } finally {
    reader.releaseLock();
  }
}

function resolveAnchorDate(headerValue: string | null, receivedAt: number): string {
  if (!headerValue) return jakartaDate(receivedAt);
  try {
    validateToday(headerValue.trim());
    return headerValue.trim();
  } catch {
    throw new HttpError(400, "Use YYYY-MM-DD in X-Fud-Date.");
  }
}

export async function ingestMediaUpload(
  request: Request,
  env: Env,
  userId: string,
  options: { caller?: McpOwner } = {},
) {
  if (request.method !== "POST") throw new HttpError(405, "Use POST for media uploads.");
  if (options.caller) {
    const grant = await new GroupChanges(env.DB, userId).grant(options.caller);
    if (grant.access !== "write")
      throw new HttpError(403, "Enable write access for this AI connection in Fud Settings.");
  }
  const spec = mediaSpec(request.headers.get("Content-Type"));
  if (!spec)
    throw new HttpError(
      415,
      "Unsupported media type. Upload audio (ogg/mp3/m4a/wav/webm), image (jpeg/png/webp), or PDF.",
    );

  const receivedAt = Date.now();
  const jakartaToday = resolveAnchorDate(request.headers.get("X-Fud-Date"), receivedAt);
  const bytes = await readBoundedBytes(request, spec.maxBytes);
  const { drafts, skipped } = await extractWithGemini(
    env,
    { bytes, mimeType: spec.mimeType, kind: spec.kind },
    { jakartaToday, receivedAt },
  );

  const payees = await new Ledger(env.DB, userId).payeeMap();
  // The Owner's saved Payees and keywords win, then the guess shown the Owner's own examples,
  // then the extractor's guess, which knows nothing of the Owner's conventions.
  const staged = await Promise.all(
    drafts.map(async (draft) => {
      const suggestion = await resolveGroupSuggestion(env, userId, draft.counterparty, payees, {
        amountMinor: draft.amountMinor,
        currency: draft.currency,
        allowOwn: options.caller === undefined,
      });
      return {
        ...draft,
        suggestedGroupId: suggestion.groupId ?? draft.suggestedGroupId ?? null,
        suggestionSource:
          suggestion.groupId !== null
            ? suggestion.source === "deterministic"
              ? ("deterministic" as const)
              : ("gemini" as const)
            : (draft.suggestionSource ?? null),
      };
    }),
  );

  const created = await new Ingestion(env.DB, userId).createDrafts(staged, {
    caller: options.caller,
  });
  return { drafts: created, skipped };
}

const UPLOAD_TTL_MS = 15 * 60_000;
const linkHeaders = {
  "Cache-Control": "private, no-store",
  "Referrer-Policy": "no-referrer",
  "X-Content-Type-Options": "nosniff",
};

function base64url(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replaceAll("+", "-")
    .replaceAll("/", "_")
    .replaceAll("=", "");
}

async function tokenHash(token: string) {
  return base64url(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(token))),
  );
}

/**
 * A one-time upload link for clients that can POST a file but cannot attach the Owner's
 * Bearer token, such as a WhatsApp assistant. D1 keeps only the token's hash.
 */
export async function createMediaUpload(
  env: Env,
  owner: McpOwner,
  grant: { access: string; generation: number },
  origin: string,
  now = Date.now(),
) {
  if (grant.access !== "write")
    throw new HttpError(403, "Enable write access for this AI connection in Fud Settings.");
  const token = base64url(crypto.getRandomValues(new Uint8Array(32)));
  const expiresAt = now + UPLOAD_TTL_MS;
  await env.DB.batch([
    env.DB.prepare("DELETE FROM mediaUploads WHERE expiresAt <= ?").bind(now),
    env.DB.prepare(
      "INSERT INTO mediaUploads (tokenHash, userId, consentId, clientId, generation, expiresAt) VALUES (?, ?, ?, ?, ?, ?)",
    ).bind(
      await tokenHash(token),
      owner.userId,
      owner.consentId,
      owner.clientId,
      grant.generation,
      expiresAt,
    ),
  ]);
  return {
    uploadUrl: new URL(`/media/${token}`, origin).toString(),
    expiresAt: new Date(expiresAt).toISOString(),
  };
}

/** POST /media/<token>. The token is the credential, so every link failure answers the same 404. */
export async function receiveMediaUpload(request: Request, env: Env, now = Date.now()) {
  const token = /^\/media\/([\w-]{43})$/.exec(new URL(request.url).pathname)?.[1];
  if (request.method !== "POST" || !token)
    return Response.json(
      { error: "Upload link not found." },
      { status: 404, headers: linkHeaders },
    );
  const hash = await tokenHash(token);
  // Claim before extraction so a replayed link cannot spend a second Gemini call.
  const claimed = await env.DB.prepare(
    `UPDATE mediaUploads SET usedAt = ?
     WHERE tokenHash = ? AND usedAt IS NULL AND expiresAt > ?
       AND EXISTS (SELECT 1 FROM mcpGrants g WHERE g.userId = mediaUploads.userId
         AND g.consentId = mediaUploads.consentId AND g.clientId = mediaUploads.clientId
         AND g.access = 'write' AND g.generation = mediaUploads.generation)
     RETURNING userId, consentId, clientId`,
  )
    .bind(now, hash, now)
    .first<McpOwner>();
  if (!claimed)
    return Response.json(
      { error: "Upload link not found." },
      { status: 404, headers: linkHeaders },
    );
  try {
    const result = await ingestMediaUpload(request, env, claimed.userId, {
      caller: { userId: claimed.userId, consentId: claimed.consentId, clientId: claimed.clientId },
    });
    return Response.json(result, { status: 201, headers: linkHeaders });
  } catch (error) {
    // No draft was written. Release the link so the client can fix the upload and retry.
    await env.DB.prepare("UPDATE mediaUploads SET usedAt = NULL WHERE tokenHash = ? AND usedAt = ?")
      .bind(hash, now)
      .run()
      .catch(() => undefined);
    if (error instanceof HttpError)
      return Response.json(
        { error: error.message },
        { status: error.status, headers: linkHeaders },
      );
    // The path holds the credential. Log a fixed message only.
    console.error("fud_media_upload_failed");
    return Response.json(
      { error: "Your request could not be completed. Try again." },
      { status: 503, headers: linkHeaders },
    );
  }
}
