import { mediaSpec } from "../domain/ingestion";
import { jakartaDate, validateToday } from "../domain/spendingRules";
import { extractWithGemini, resolveGroupSuggestion } from "./ai-extract";
import type { Env } from "./env";
import { HttpError } from "./errors";
import { GroupChanges } from "./group-changes";
import { Ingestion } from "./ingestion";
import { Ledger } from "./ledger";
import type { McpOwner } from "./mcp-auth";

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

function resolveAnchorDate(headerValue: string | null): string {
  if (!headerValue) return jakartaDate(Date.now());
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

  const jakartaToday = resolveAnchorDate(request.headers.get("X-Fud-Date"));
  const bytes = await readBoundedBytes(request, spec.maxBytes);
  const draftId = crypto.randomUUID();
  const extracted = await extractWithGemini(
    env,
    { bytes, mimeType: spec.mimeType, kind: spec.kind },
    { jakartaToday },
  );

  const ledger = new Ledger(env.DB, userId);
  const payees = await ledger.payeeMap();
  const suggestion = await resolveGroupSuggestion(env, extracted.counterparty, payees, {
    notes: extracted.notes,
    paymentMethod: extracted.paymentMethod,
    amountMinor: extracted.amountMinor,
    currency: extracted.currency,
    allowOwn: options.caller === undefined,
  });

  // Deterministic Payee history/keywords take priority; otherwise keep Gemini's or Clef's suggestion.
  let suggestedGroupId = extracted.suggestedGroupId ?? null;
  let suggestionSource = extracted.suggestionSource ?? null;
  if (suggestion.source === "deterministic" && suggestion.groupId !== null) {
    suggestedGroupId = suggestion.groupId;
    suggestionSource = "deterministic";
  } else if (suggestedGroupId === null && suggestion.groupId !== null) {
    suggestedGroupId = suggestion.groupId;
    suggestionSource = suggestion.source === "clef" ? "clef" : null;
  }

  let r2Key: string | null = null;
  if (env.MEDIA) {
    r2Key = `${userId}/sources/${draftId}`;
    await env.MEDIA.put(r2Key, bytes, {
      httpMetadata: { contentType: spec.mimeType },
    });
  }

  const ingestion = new Ingestion(env.DB, userId);
  return ingestion.createDraft(
    {
      ...extracted,
      suggestedGroupId,
      suggestionSource,
    },
    {
      caller: options.caller,
      r2Key,
      id: draftId,
    },
  );
}
