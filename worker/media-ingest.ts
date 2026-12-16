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
  const extracted = await extractWithGemini(
    env,
    { bytes, mimeType: spec.mimeType, kind: spec.kind },
    { jakartaToday, receivedAt },
  );

  const ledger = new Ledger(env.DB, userId);
  const payees = await ledger.payeeMap();
  const suggestion = await resolveGroupSuggestion(env, userId, extracted.counterparty, payees, {
    amountMinor: extracted.amountMinor,
    currency: extracted.currency,
    allowOwn: options.caller === undefined,
  });

  // The Owner's saved Payees and keywords win, then the guess shown the Owner's own examples,
  // then the extractor's guess, which knows nothing of the Owner's conventions.
  const suggestedGroupId = suggestion.groupId ?? extracted.suggestedGroupId ?? null;
  const suggestionSource =
    suggestion.groupId !== null
      ? suggestion.source === "deterministic"
        ? "deterministic"
        : "gemini"
      : (extracted.suggestionSource ?? null);

  const ingestion = new Ingestion(env.DB, userId);
  return ingestion.createDraft(
    {
      ...extracted,
      suggestedGroupId,
      suggestionSource,
    },
    {
      caller: options.caller,
    },
  );
}
