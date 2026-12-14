import {
  readGmailSettings,
  type GmailSettings,
  type GmailStatus,
  type GmailDisconnectResult,
} from "../domain/gmail";
import type { Owner } from "./auth";
import type { Env } from "./env";
import { HttpError } from "./errors";
import {
  gmailAddress,
  gmailScope,
  googleTokens,
  GoogleError,
  readReceipt,
  receiptPage,
  revokeGoogleToken,
} from "./google";
import { recognizeReceipt, receiptConfig } from "./receipt-reader";
import { Ledger } from "./ledger";
import { maybeAlert } from "./push";

type Connection = {
  userId: string;
  id: string;
  emailAddress: string;
  sources: string;
  days: number;
  consentFrom: number;
  tokens: string;
  syncedThrough: number;
  lastImportedAt: number | null;
  lastError: string | null;
  runId: string | null;
  runFrom: number | null;
  runThrough: number | null;
  pageToken: string | null;
  leaseToken: string | null;
  leaseUntil: number;
  receiptRevision: string | null;
  receiptConnection: string | null;
  receiptEnabled: number;
};
type State = {
  stateHash: string;
  userId: string;
  sessionHash: string;
  encryptedVerifier: string;
  sources: string;
  days: number;
  consumedAt: number | null;
};

function config(env: Env) {
  const {
    GMAIL_CLIENT_ID: clientId,
    GMAIL_CLIENT_SECRET: clientSecret,
    GMAIL_REDIRECT_URI: redirectUri,
    TOKEN_ENCRYPTION_KEY: encryptionKey,
  } = env;
  if (!clientId || !clientSecret || !redirectUri || !encryptionKey)
    throw new HttpError(503, "Gmail connection is not configured.");
  const callback = new URL(redirectUri);
  if (callback.origin !== env.APP_ORIGIN || callback.pathname !== "/api/fud/gmail/callback")
    throw new HttpError(503, "Gmail connection is not configured.");
  return { clientId, clientSecret, redirectUri, encryptionKey };
}

function base64(bytes: Uint8Array) {
  return btoa(String.fromCharCode(...bytes))
    .replace(/\+/g, "-")
    .replace(/\//g, "_")
    .replace(/=+$/, "");
}

function bytes(value: string) {
  return Uint8Array.from(atob(value.replace(/-/g, "+").replace(/_/g, "/")), (character) =>
    character.charCodeAt(0),
  );
}

async function hash(value: string) {
  return base64(
    new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value))),
  );
}

async function key(env: Env) {
  try {
    const value = bytes(config(env).encryptionKey);
    if (value.byteLength !== 32) throw new Error();
    return await crypto.subtle.importKey("raw", value, "AES-GCM", false, ["encrypt", "decrypt"]);
  } catch {
    throw new HttpError(503, "Gmail connection is not configured.");
  }
}

async function seal(env: Env, value: string, context: string) {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt(
    { name: "AES-GCM", iv, additionalData: new TextEncoder().encode(context) },
    await key(env),
    new TextEncoder().encode(value),
  );
  return `v1.${base64(iv)}.${base64(new Uint8Array(encrypted))}`;
}

async function open(env: Env, value: string, context: string) {
  const [version, iv, encrypted, extra] = value.split(".");
  try {
    if (version !== "v1" || !iv || !encrypted || extra !== undefined) throw new Error();
    const decrypted = await crypto.subtle.decrypt(
      { name: "AES-GCM", iv: bytes(iv), additionalData: new TextEncoder().encode(context) },
      await key(env),
      bytes(encrypted),
    );
    return new TextDecoder("utf-8", { fatal: true }).decode(decrypted);
  } catch {
    throw new GoogleError("reconnect");
  }
}

function settings(row: { sources: string; days: number }): GmailSettings {
  const value = readGmailSettings({ sources: JSON.parse(row.sources), days: row.days });
  if (!value) throw new GoogleError("format");
  return value;
}

export async function gmailStatus(env: Env, owner: Owner): Promise<GmailStatus> {
  let configured = true;
  try {
    config(env);
  } catch {
    configured = false;
  }
  const row = await env.DB.prepare("SELECT * FROM gmailConnections WHERE userId = ?")
    .bind(owner.userId)
    .first<Connection>();
  const available = !!receiptConfig(env, owner.userId);
  if (!row) return { configured, connection: null };
  const filter = settings(row);
  const current = row.receiptConnection === row.id;
  const enabled = current && row.receiptEnabled === 1;
  return {
    configured,
    connection: {
      emailAddress: row.emailAddress,
      ...filter,
      ...(filter.sources.includes("receipts") && (enabled || available)
        ? {
            receiptAi: {
              revision: current ? (row.receiptRevision ?? row.id) : row.id,
              enabled,
              available,
            },
          }
        : {}),
      lastImportedAt: row.lastImportedAt,
      status: row.lastError
        ? "error"
        : row.runId || row.lastImportedAt === null
          ? "importing"
          : "idle",
      error:
        row.lastError === "reconnect"
          ? "Reconnect Gmail to continue importing."
          : row.lastError
            ? "Import paused. Fud will try again."
            : null,
    },
  };
}

export async function beginGmail(env: Env, owner: Owner, input: GmailSettings) {
  const { clientId, redirectUri } = config(env);
  const state = base64(crypto.getRandomValues(new Uint8Array(32)));
  const verifier = base64(crypto.getRandomValues(new Uint8Array(32)));
  const stateHash = await hash(state);
  const sessionHash = await hash(owner.sessionId);
  const encrypted = await seal(env, verifier, `state:${owner.userId}:${stateHash}`);
  await env.DB.batch([
    env.DB.prepare("DELETE FROM gmailStates WHERE userId = ? OR expiresAt <= ?").bind(
      owner.userId,
      Date.now(),
    ),
    env.DB.prepare(
      "INSERT INTO gmailStates (stateHash,userId,sessionHash,expiresAt,encryptedVerifier,sources,days) VALUES (?,?,?,?,?,?,?)",
    ).bind(
      stateHash,
      owner.userId,
      sessionHash,
      Date.now() + 10 * 60_000,
      encrypted,
      JSON.stringify(input.sources),
      input.days,
    ),
  ]);
  const url = new URL("https://accounts.google.com/o/oauth2/v2/auth");
  url.search = new URLSearchParams({
    client_id: clientId,
    redirect_uri: redirectUri,
    response_type: "code",
    scope: gmailScope,
    access_type: "offline",
    prompt: "consent select_account",
    state,
    code_challenge: await hash(verifier),
    code_challenge_method: "S256",
  }).toString();
  return { url: url.toString() };
}

export async function finishGmail(
  env: Env,
  owner: Owner,
  input: { code?: string; state: string; error?: string },
) {
  const { clientId, clientSecret, redirectUri } = config(env);
  const stateHash = await hash(input.state);
  const intent = await env.DB.prepare(
    "UPDATE gmailStates SET consumedAt = ? WHERE stateHash = ? AND userId = ? AND sessionHash = ? AND expiresAt > ? AND consumedAt IS NULL RETURNING *",
  )
    .bind(Date.now(), stateHash, owner.userId, await hash(owner.sessionId), Date.now())
    .first<State>();
  if (!intent) throw new HttpError(400, "Gmail connection expired. Start again.");
  let refreshToken: string | undefined;
  let activated = false;
  try {
    if (input.error || !input.code) throw new HttpError(400, "Gmail connection was cancelled.");
    const verifier = await open(
      env,
      intent.encryptedVerifier,
      `state:${owner.userId}:${stateHash}`,
    );
    const tokens = await googleTokens(clientId, clientSecret, {
      code: input.code,
      verifier,
      redirectUri,
    });
    refreshToken = tokens.refreshToken;
    if (!refreshToken) throw new HttpError(400, "Grant Gmail access again to enable imports.");
    const emailAddress = await gmailAddress(tokens.accessToken);
    const id = crypto.randomUUID();
    const encrypted = await seal(
      env,
      JSON.stringify({ ...tokens, refreshToken }),
      `tokens:${owner.userId}:${id}`,
    );
    const consentFrom = Date.now() - intent.days * 86_400_000;
    // Keep the claimed intent until commit so Disconnect also cancels an in-flight callback.
    const [result] = await env.DB.batch([
      env.DB.prepare(
        `INSERT INTO gmailConnections
      (userId,id,emailAddress,sources,days,consentFrom,tokens,syncedThrough)
      SELECT ?,?,?,?,?,?,?,? WHERE EXISTS (SELECT 1 FROM gmailStates WHERE stateHash = ? AND userId = ? AND consumedAt = ?)
      ON CONFLICT(userId) DO UPDATE SET id=excluded.id,emailAddress=excluded.emailAddress,sources=excluded.sources,days=excluded.days,
      receiptConnection=NULL,receiptRevision=NULL,receiptEnabled=0,consentFrom=excluded.consentFrom,tokens=excluded.tokens,syncedThrough=excluded.syncedThrough,lastImportedAt=NULL,lastError=NULL,
      runId=NULL,runFrom=NULL,runThrough=NULL,pageToken=NULL,leaseToken=NULL,leaseUntil=0`,
      ).bind(
        owner.userId,
        id,
        emailAddress,
        intent.sources,
        intent.days,
        consentFrom,
        encrypted,
        consentFrom,
        stateHash,
        owner.userId,
        intent.consumedAt,
      ),
      env.DB.prepare(
        "DELETE FROM receiptAttempts WHERE userId=? AND EXISTS (SELECT 1 FROM gmailConnections WHERE userId=? AND id=?)",
      ).bind(owner.userId, owner.userId, id),
    ]);
    if (!result.meta.changes) throw new HttpError(400, "Gmail connection was cancelled.");
    activated = true;
    // Cron recovers the committed connection if this enqueue fails.
    try {
      await env.JOBS.send({ kind: "gmail", userId: owner.userId, connectionId: id });
    } catch {
      /* Durable connection remains due. */
    }
    return { connected: true };
  } finally {
    await env.DB.prepare("DELETE FROM gmailStates WHERE stateHash = ? AND userId = ?")
      .bind(stateHash, owner.userId)
      .run();
    if (!activated && refreshToken) await revokeGoogleToken(refreshToken);
  }
}

export async function disconnectGmail(env: Env, owner: Owner): Promise<GmailDisconnectResult> {
  const results = await env.DB.batch<{ id: string; tokens: string }>([
    env.DB.prepare("DELETE FROM gmailStates WHERE userId = ?").bind(owner.userId),
    env.DB.prepare("DELETE FROM gmailConnections WHERE userId = ? RETURNING *").bind(owner.userId),
  ]);
  const removed = results[1].results[0];
  if (removed && typeof removed.id === "string" && typeof removed.tokens === "string") {
    try {
      const token: unknown = JSON.parse(
        await open(env, removed.tokens, `tokens:${owner.userId}:${removed.id}`),
      );
      if (
        typeof token === "object" &&
        token !== null &&
        "refreshToken" in token &&
        typeof token.refreshToken === "string"
      ) {
        return { disconnected: true, revoked: await revokeGoogleToken(token.refreshToken) };
      }
    } catch {
      return { disconnected: true, revoked: false };
    }
    return { disconnected: true, revoked: false };
  }
  return { disconnected: true, revoked: true };
}

export async function setReceiptAi(env: Env, owner: Owner, revision: string, enabled: boolean) {
  if (enabled && !receiptConfig(env, owner.userId))
    throw new HttpError(503, "Receipt assistance is unavailable.");
  const next = crypto.randomUUID();
  // Restart the consented search on opt-in, including an initial import already in progress.
  const restart = enabled
    ? `,runId=?,runFrom=consentFrom,runThrough=?,pageToken=NULL,
    leaseToken=NULL,leaseUntil=0,lastError=NULL`
    : "";
  const [updated] = await env.DB.batch<{ id: string }>([
    env.DB.prepare(
      `UPDATE gmailConnections SET receiptConnection=id,receiptRevision=?,receiptEnabled=? ${restart}
    WHERE userId=? AND (CASE WHEN receiptConnection=id THEN receiptRevision ELSE id END)=?
    AND (receiptConnection IS id AND receiptEnabled=1)<>?
    AND EXISTS (SELECT 1 FROM json_each(sources) WHERE value='receipts')
    AND (?=0 OR lastError IS NOT 'reconnect') RETURNING id`,
    ).bind(
      next,
      Number(enabled),
      ...(enabled ? [crypto.randomUUID(), Date.now()] : []),
      owner.userId,
      revision,
      Number(enabled),
      Number(enabled),
    ),
    env.DB.prepare(
      `DELETE FROM receiptAttempts WHERE userId=? AND EXISTS (
      SELECT 1 FROM gmailConnections WHERE userId=? AND receiptRevision=?)`,
    ).bind(owner.userId, owner.userId, next),
  ]);
  const row = updated.results[0];
  if (!row) throw new HttpError(409, "Refresh the current Gmail connection.");
  if (enabled) {
    try {
      await env.JOBS.send({ kind: "gmail", userId: owner.userId, connectionId: row.id });
    } catch {
      /* Cron resumes the durable import. */
    }
  }
  return { saved: true };
}

export async function requestGmailSync(env: Env, owner: Owner) {
  const now = Date.now();
  // The run marker coalesces tabs and lets Cron recover a failed queue send.
  const row = await env.DB.prepare(
    `
    UPDATE gmailConnections SET runId=?,runFrom=MAX(consentFrom,syncedThrough-600000),runThrough=?,pageToken=NULL
    WHERE userId=? AND lastError IS NULL AND runId IS NULL AND leaseUntil<=?
      AND lastImportedAt IS NOT NULL AND lastImportedAt<=? RETURNING id`,
  )
    .bind(crypto.randomUUID(), now, owner.userId, now, now - 5 * 60_000)
    .first<{ id: string }>();
  if (row) await env.JOBS.send({ kind: "gmail", userId: owner.userId, connectionId: row.id });
  return { queued: !!row };
}

export async function requestGmailImport(env: Env, owner: Owner) {
  const row = await env.DB.prepare("SELECT * FROM gmailConnections WHERE userId = ?")
    .bind(owner.userId)
    .first<Connection>();
  if (!row) throw new HttpError(409, "Connect Gmail before importing.");
  if (row.lastError === "reconnect")
    throw new HttpError(409, "Reconnect Gmail to continue importing.");
  await env.DB.prepare(
    `UPDATE gmailConnections SET runId=?,runFrom=consentFrom,runThrough=?,pageToken=NULL,lastError=NULL
    WHERE userId=? AND id=? AND runId IS NULL AND leaseUntil <= ?`,
  )
    .bind(crypto.randomUUID(), Date.now(), owner.userId, row.id, Date.now())
    .run();
  await env.JOBS.send({ kind: "gmail", userId: owner.userId, connectionId: row.id });
  return { queued: true };
}

async function accessToken(env: Env, row: Connection) {
  const value: unknown = JSON.parse(await open(env, row.tokens, `tokens:${row.userId}:${row.id}`));
  if (
    typeof value !== "object" ||
    value === null ||
    !("accessToken" in value) ||
    typeof value.accessToken !== "string" ||
    !("refreshToken" in value) ||
    typeof value.refreshToken !== "string" ||
    !("expiresAt" in value) ||
    typeof value.expiresAt !== "number"
  )
    throw new GoogleError("reconnect");
  if (value.expiresAt > Date.now() + 60_000) return value.accessToken;
  const { clientId, clientSecret } = config(env);
  const tokens = await googleTokens(clientId, clientSecret, { refreshToken: value.refreshToken });
  const encrypted = await seal(
    env,
    JSON.stringify({ ...tokens, refreshToken: tokens.refreshToken ?? value.refreshToken }),
    `tokens:${row.userId}:${row.id}`,
  );
  await env.DB.prepare(
    "UPDATE gmailConnections SET tokens=? WHERE userId=? AND id=? AND leaseToken=?",
  )
    .bind(encrypted, row.userId, row.id, row.leaseToken)
    .run();
  return tokens.accessToken;
}

async function active(env: Env, row: Connection) {
  return (
    (await env.DB.prepare(
      "SELECT 1 AS present FROM gmailConnections WHERE userId=? AND id=? AND leaseToken=?",
    )
      .bind(row.userId, row.id, row.leaseToken)
      .first()) !== null
  );
}

export async function importGmailPage(env: Env, userId: string, connectionId: string) {
  const now = Date.now();
  const leaseToken = crypto.randomUUID();
  let row = await env.DB.prepare(
    `UPDATE gmailConnections SET leaseToken=?,leaseUntil=?
    WHERE userId=? AND id=? AND leaseUntil<=? AND (lastError IS NULL OR lastError!='reconnect')
    AND (runId IS NOT NULL OR lastImportedAt IS NULL OR lastImportedAt<=?) RETURNING *`,
  )
    .bind(leaseToken, now + 10 * 60_000, userId, connectionId, now, now - 4 * 60_000)
    .first<Connection>();
  if (!row) return;
  try {
    if (row.runId === null) {
      row = await env.DB.prepare(
        `UPDATE gmailConnections SET runId=?,runFrom=MAX(consentFrom,syncedThrough-600000),runThrough=?,pageToken=NULL
        WHERE userId=? AND id=? AND leaseToken=? RETURNING *`,
      )
        .bind(crypto.randomUUID(), now, userId, connectionId, leaseToken)
        .first<Connection>();
      if (!row) return;
    }
    if (row.runFrom === null || row.runThrough === null) throw new GoogleError("format");
    const filter = {
      sources: settings(row).sources,
      mailbox: row.emailAddress,
      from: row.runFrom,
      through: row.runThrough,
    };
    const token = await accessToken(env, row);
    if (!(await active(env, row))) return;
    const page = await receiptPage(token, filter, row.pageToken);
    const ledger = new Ledger(env.DB, userId);
    for (const id of page.ids) {
      if (!(await active(env, row))) return;
      if (await ledger.isParsed(id, row.emailAddress)) continue;
      const email = await readReceipt(token, id, filter);
      if (!email) continue;
      const session = row;
      const { inserted, newTransaction } = await ledger.receive(email, connectionId, () =>
        recognizeReceipt(env, session, email),
      );
      if (inserted && newTransaction) await maybeAlert(env, userId);
    }
    // Page progress follows all receipt commits. Replaying an unfinished page cannot duplicate money.
    const result =
      page.nextPageToken === null
        ? await env.DB.prepare(
            `UPDATE gmailConnections SET syncedThrough=MAX(syncedThrough,runThrough),lastImportedAt=?,lastError=NULL,
        runId=NULL,runFrom=NULL,runThrough=NULL,pageToken=NULL,leaseToken=NULL,leaseUntil=0 WHERE userId=? AND id=? AND leaseToken=?`,
          )
            .bind(Date.now(), userId, connectionId, leaseToken)
            .run()
        : await env.DB.prepare(
            "UPDATE gmailConnections SET pageToken=?,lastError=NULL,leaseToken=NULL,leaseUntil=0 WHERE userId=? AND id=? AND leaseToken=?",
          )
            .bind(page.nextPageToken, userId, connectionId, leaseToken)
            .run();
    if (result.meta.changes > 0 && page.nextPageToken !== null)
      await env.JOBS.send({ kind: "gmail", userId, connectionId });
  } catch (error) {
    const code = error instanceof GoogleError ? error.code : "temporary";
    await env.DB.prepare(
      `UPDATE gmailConnections SET lastError=?,pageToken=CASE WHEN ?='page' THEN NULL ELSE pageToken END,
      leaseToken=NULL,leaseUntil=0 WHERE userId=? AND id=? AND leaseToken=?`,
    )
      .bind(
        code === "reconnect" ? "reconnect" : code === "page" ? null : "temporary",
        code,
        userId,
        connectionId,
        leaseToken,
      )
      .run();
    if (code !== "reconnect") throw new GoogleError("temporary");
  }
}

export async function resumeGmail(env: Env) {
  await env.DB.prepare("DELETE FROM receiptAttempts WHERE attemptedAt <= ?")
    .bind(Date.now() - 30 * 86400000)
    .run();
  await env.DB.prepare("DELETE FROM gmailStates WHERE expiresAt <= ?").bind(Date.now()).run();
  const rows = await env.DB.prepare(
    `SELECT userId,id FROM gmailConnections WHERE leaseUntil<=? AND (lastError IS NULL OR lastError!='reconnect')
    AND (runId IS NOT NULL OR lastImportedAt IS NULL OR lastImportedAt<=?) ORDER BY COALESCE(lastImportedAt,0) LIMIT 100`,
  )
    .bind(Date.now(), Date.now() - 60 * 60_000)
    .all<{ userId: string; id: string }>();
  if (rows.results.length)
    await env.JOBS.sendBatch(
      rows.results.map((row) => ({
        body: { kind: "gmail", userId: row.userId, connectionId: row.id },
      })),
    );
}
