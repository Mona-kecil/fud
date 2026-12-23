// `Mailboxes` on D1. A Worker invocation gets 50 statements: a call is one, or two when it
// writes a skip and gives the mailbox back in one batch.
import type { D1Database } from "@cloudflare/workers-types";
import { Clock, Effect, Schema } from "effect";
import { StoreError } from "../../core/commit.ts";
import {
  dueAfterMs,
  leaseMs,
  retryWaits,
  type Failure,
  type Lease,
  type Mailbox,
  type MailboxesShape,
  type SetAside,
} from "../../core/mailboxes.ts";
import { Sender } from "../../core/model.ts";
import { CurrentOwner } from "../../core/services.ts";

const json = <S extends Schema.ConstraintDecoder<unknown>>(schema: S) =>
  Schema.fromJsonString(schema);

const Row = Schema.Struct({
  id: Schema.String,
  emailAddress: Schema.String,
  consentFrom: Schema.Int,
  tokens: Schema.String,
  syncedThrough: Schema.Int,
  lastImportedAt: Schema.NullOr(Schema.Int),
  lastError: Schema.NullOr(Schema.Literals(["temporary", "reconnect"])),
  lookedBackAt: Schema.Int,
  readSenders: json(Schema.Array(Sender)),
  runId: Schema.NullOr(Schema.String),
  runFrom: Schema.NullOr(Schema.Int),
  runThrough: Schema.NullOr(Schema.Int),
  runSenders: Schema.NullOr(json(Schema.Array(Sender))),
  pageToken: Schema.NullOr(Schema.String),
  pass: Schema.Int,
  found: Schema.Int,
  currentId: Schema.NullOr(Schema.String),
  tries: Schema.Int,
  retryAt: Schema.Int,
});
const decodeRow = Schema.decodeUnknownSync(Row);

const Due = Schema.Struct({
  messageId: Schema.String,
  tries: Schema.Int,
  nextTryAt: Schema.NullOr(Schema.Int),
});
const decodeDue = Schema.decodeUnknownSync(Due);

const decodeSetAside: (row: unknown) => SetAside = Schema.decodeUnknownSync(
  Schema.Struct({
    ...Due.fields,
    reason: Schema.Literals(["headers", "body", "model", "store", "killed"]),
    at: Schema.Int,
  }),
);

function mailboxOf(stored: unknown): Mailbox {
  const row = decodeRow(stored);
  const run =
    row.runId === null ||
    row.runFrom === null ||
    row.runThrough === null ||
    row.runSenders === null
      ? null
      : {
          id: row.runId,
          from: row.runFrom,
          through: row.runThrough,
          senders: row.runSenders,
          pageToken: row.pageToken,
          pass: row.pass,
          found: row.found === 1,
        };
  return {
    connectionId: row.id,
    emailAddress: row.emailAddress,
    consentFrom: row.consentFrom,
    tokens: row.tokens,
    syncedThrough: row.syncedThrough,
    lastImportedAt: row.lastImportedAt,
    lastError: row.lastError,
    lookedBackAt: row.lookedBackAt,
    readSenders: row.readSenders,
    run,
    current: row.currentId === null ? null : { id: row.currentId, tries: row.tries },
    retryAt: row.retryAt,
  };
}

/** `?1` is now and `?2` the latest finish that is due again. */
const due = `leaseUntil <= ?1 AND retryAt <= ?1 AND lastError IS NOT 'reconnect'
  AND (runId IS NOT NULL OR lastImportedAt IS NULL OR lastImportedAt <= ?2)`;

const freed = "leaseToken = NULL, leaseUntil = 0";

/** The connection a lease still holds: every write is made through it. */
const holds = "ownerId = ?1 AND id = ?2 AND leaseToken = ?3";
/** A dealt-with email needs no count and no wait. */
const settled = `currentId = NULL, tries = 0, retryAt = 0, lastError = NULL, ${freed}`;

export function makeD1Mailboxes(db: D1Database): MailboxesShape {
  // No cause text: a failed decode quotes the row, and the row holds an address.
  const attempt = <A>(operation: string, use: () => Promise<A>) =>
    Effect.tryPromise({
      try: use,
      catch: () => new StoreError({ operation, detail: "the mailbox call failed" }),
    });

  const owned = <A>(operation: string, use: (ownerId: string, now: number) => Promise<A>) =>
    Effect.gen(function* () {
      const { id } = yield* CurrentOwner;
      const now = yield* Clock.currentTimeMillis;
      return yield* attempt(operation, () => use(id, now));
    });

  /** `set` numbers its values from `?4`. */
  const update = (ownerId: string, lease: Lease, set: string, ...values: unknown[]) =>
    db
      .prepare(`UPDATE gmailConnections SET ${set} WHERE ${holds}`)
      .bind(ownerId, lease.connectionId, lease.token, ...values);

  const write = (operation: string, lease: Lease, set: string, ...values: unknown[]) =>
    owned(operation, async (ownerId) => {
      const { meta } = await update(ownerId, lease, set, ...values).run();
      return meta.changes > 0;
    });

  /**
   * Keeps a row for an email with no source and gives the mailbox back, together. A row for
   * one run takes the run's id, and a set-aside row that is already there keeps its schedule.
   */
  const skip = (
    operation: string,
    lease: Lease,
    messageId: string,
    reason: Failure | "refused" | "passed",
    domain: string | null,
  ) =>
    owned(operation, async (ownerId, now) => {
      const scheduled = reason !== "refused" && reason !== "passed";
      const [, released] = await db.batch([
        db
          .prepare(
            `INSERT INTO mailSkips
               (ownerId, connectionId, messageId, reason, domain, nextTryAt, at, runId)
             SELECT ownerId, id, ?4, ?5, ?6, ?7, ?8, ${reason === "passed" ? "runId" : "NULL"}
             FROM gmailConnections WHERE ${holds}
             ON CONFLICT (ownerId, connectionId, messageId) DO UPDATE SET
               reason = excluded.reason, domain = excluded.domain, runId = excluded.runId,
               ${
                 scheduled
                   ? // A run that started over can set aside what the old one passed.
                     `tries = CASE mailSkips.reason WHEN 'passed' THEN 0 ELSE mailSkips.tries END,
               nextTryAt = CASE mailSkips.reason WHEN 'passed' THEN excluded.nextTryAt
                 ELSE mailSkips.nextTryAt END`
                   : "tries = 0, nextTryAt = NULL"
               }`,
          )
          .bind(
            ownerId,
            lease.connectionId,
            lease.token,
            messageId,
            reason,
            domain,
            scheduled ? now + retryWaits[0]! : null,
            now,
          ),
        update(ownerId, lease, settled),
      ]);
      return released!.meta.changes > 0;
    });

  return {
    find: () =>
      owned("mailbox.find", async (ownerId) => {
        const row = await db
          .prepare("SELECT * FROM gmailConnections WHERE ownerId = ?1")
          .bind(ownerId)
          .first();
        return row === null ? null : mailboxOf(row);
      }),

    claim: (connectionId) =>
      owned("mailbox.claim", async (ownerId, now) => {
        const lease = { connectionId, token: crypto.randomUUID() };
        const row = await db
          .prepare(
            `UPDATE gmailConnections SET leaseToken = ?5, leaseUntil = ?6, migrated = 0
             WHERE ${due} AND ownerId = ?3 AND id = ?4 RETURNING *`,
          )
          .bind(now, now - dueAfterMs, ownerId, connectionId, lease.token, now + leaseMs)
          .first();
        return row === null ? null : { lease, mailbox: mailboxOf(row) };
      }),

    held: (lease) =>
      owned("mailbox.held", async (ownerId) => {
        const row = await db
          .prepare(
            "SELECT 1 FROM gmailConnections WHERE ownerId = ?1 AND id = ?2 AND leaseToken = ?3",
          )
          .bind(ownerId, lease.connectionId, lease.token)
          .first();
        return row !== null;
      }),

    begin: (lease, { id, from, through, senders }) =>
      write(
        "mailbox.begin",
        lease,
        `runId = ?4, runFrom = ?5, runThrough = ?6, runSenders = ?7,
         pageToken = NULL, pass = 1, found = 0`,
        id,
        from,
        through,
        JSON.stringify(senders),
      ),

    renewTokens: (lease, sealed) => write("mailbox.renewTokens", lease, "tokens = ?4", sealed),

    countTry: (lease, messageId, tries, retryAt) =>
      write(
        "mailbox.countTry",
        lease,
        "currentId = ?4, tries = ?5, retryAt = ?6",
        messageId,
        tries,
        retryAt,
      ),

    dealt: (lease, mailbox, ids) =>
      owned("mailbox.dealt", async (ownerId) => {
        const { results } = await db
          .prepare(
            `SELECT messageId FROM sources WHERE ownerId = ?1 AND mailbox = ?3
               AND messageId IN (SELECT value FROM json_each(?4)) AND messageId IS NOT NULL
             UNION
             SELECT messageId FROM mailSkips WHERE ownerId = ?1 AND connectionId = ?2
               AND messageId IN (SELECT value FROM json_each(?4))
               AND (runId IS NULL OR runId =
                 (SELECT runId FROM gmailConnections WHERE ownerId = ?1 AND id = ?2))`,
          )
          .bind(ownerId, lease.connectionId, mailbox, JSON.stringify(ids))
          .all<{ messageId: string }>();
        return results.map(({ messageId }) => messageId);
      }),

    dueRetry: (lease, by) =>
      owned("mailbox.dueRetry", async (ownerId) => {
        const row = await db
          .prepare(
            `SELECT messageId, tries, nextTryAt FROM mailSkips
             WHERE ownerId = ?1 AND connectionId = ?2 AND nextTryAt <= ?3
             ORDER BY nextTryAt, messageId LIMIT 1`,
          )
          .bind(ownerId, lease.connectionId, by)
          .first();
        return row === null ? null : decodeDue(row);
      }),

    reschedule: (lease, messageId, tries, nextTryAt) =>
      owned("mailbox.reschedule", async (ownerId) => {
        const { meta } = await db
          .prepare(
            `UPDATE mailSkips SET tries = ?5, nextTryAt = ?6
             WHERE ownerId = ?1 AND connectionId = ?2 AND messageId = ?4
               AND EXISTS (SELECT 1 FROM gmailConnections WHERE ${holds})`,
          )
          .bind(ownerId, lease.connectionId, lease.token, messageId, tries, nextTryAt)
          .run();
        return meta.changes > 0;
      }),

    pass: (lease, messageId) => skip("mailbox.pass", lease, messageId, "passed", null),
    refuse: (lease, messageId, domain) =>
      skip("mailbox.refuse", lease, messageId, "refused", domain),
    setAside: (lease, messageId, reason) =>
      skip("mailbox.setAside", lease, messageId, reason, null),

    recorded: (lease) => write("mailbox.recorded", lease, `found = 1, ${settled}`),

    forget: (lease, messageId) =>
      owned("mailbox.forget", async (ownerId) => {
        const [, released] = await db.batch([
          db
            .prepare(
              `DELETE FROM mailSkips WHERE ownerId = ?1 AND connectionId = ?2 AND messageId = ?4
                 AND EXISTS (SELECT 1 FROM gmailConnections WHERE ${holds})`,
            )
            .bind(ownerId, lease.connectionId, lease.token, messageId),
          update(ownerId, lease, settled),
        ]);
        return released!.meta.changes > 0;
      }),

    turnPage: (lease, pageToken, again = false) =>
      write(
        "mailbox.turnPage",
        lease,
        `pageToken = ?4, pass = pass + ?5, found = CASE WHEN ?5 THEN 0 ELSE found END,
         lastError = NULL, ${freed}`,
        pageToken,
        again ? 1 : 0,
      ),

    finish: (lease, lookedBack) =>
      owned("mailbox.finish", async (ownerId, now) => {
        const [, finished] = await db.batch([
          db
            .prepare(
              `DELETE FROM mailSkips WHERE ownerId = ?1 AND connectionId = ?2 AND runId IS NOT NULL
                 AND EXISTS (SELECT 1 FROM gmailConnections WHERE ${holds} AND runId IS NOT NULL)`,
            )
            .bind(ownerId, lease.connectionId, lease.token),
          db
            .prepare(
              `UPDATE gmailConnections SET
                 syncedThrough = MAX(syncedThrough, runThrough),
                 readSenders = runSenders,
                 lookedBackAt = CASE WHEN ?5 THEN runThrough ELSE lookedBackAt END,
                 lastImportedAt = ?4, pageToken = NULL, pass = 0, found = 0,
                 runId = NULL, runFrom = NULL, runThrough = NULL, runSenders = NULL,
                 ${settled}
               WHERE ${holds} AND runId IS NOT NULL`,
            )
            .bind(ownerId, lease.connectionId, lease.token, now, lookedBack ? 1 : 0),
        ]);
        return finished!.meta.changes > 0;
      }),

    fail: (lease, error, count) =>
      write(
        "mailbox.fail",
        lease,
        `lastError = ?4, tries = COALESCE(?5, tries), retryAt = COALESCE(?6, retryAt), ${freed}`,
        error,
        count?.tries ?? null,
        count?.retryAt ?? null,
      ),

    setAsides: () =>
      owned("mailbox.setAsides", async (ownerId) => {
        const { results } = await db
          .prepare(
            `SELECT messageId, reason, tries, nextTryAt, at FROM mailSkips
             WHERE ownerId = ?1 AND reason NOT IN ('refused', 'passed')
             ORDER BY at, messageId`,
          )
          .bind(ownerId)
          .all();
        return results.map((row) => decodeSetAside(row));
      }),

    refusals: () =>
      owned("mailbox.refusals", async (ownerId) => {
        const { results } = await db
          .prepare(
            `SELECT domain, COUNT(*) AS n FROM mailSkips
             WHERE ownerId = ?1 AND reason = 'refused' GROUP BY domain`,
          )
          .bind(ownerId)
          .all<{ domain: string; n: number }>();
        return Object.fromEntries(results.map(({ domain, n }) => [domain, n]));
      }),

    retry: (messageId) =>
      owned("mailbox.retry", async (ownerId, now) => {
        const { meta } = await db
          .prepare(
            `UPDATE mailSkips SET tries = 0, nextTryAt = ?3
             WHERE ownerId = ?1 AND messageId = ?2 AND reason NOT IN ('refused', 'passed')`,
          )
          .bind(ownerId, messageId, now)
          .run();
        return meta.changes > 0;
      }),

    due: () =>
      Effect.gen(function* () {
        const now = yield* Clock.currentTimeMillis;
        return yield* attempt("mailbox.due", async () => {
          const { results } = await db
            .prepare(
              `SELECT ownerId, id AS connectionId FROM gmailConnections WHERE ${due}
               ORDER BY COALESCE(lastImportedAt, 0) LIMIT 100`,
            )
            .bind(now, now - dueAfterMs)
            .all<{ ownerId: string; connectionId: string }>();
          return results;
        });
      }),

    awaitingRates: () =>
      attempt("mailbox.awaitingRates", async () => {
        const { results } = await db
          .prepare(
            `SELECT DISTINCT ownerId FROM transactions
             WHERE pendingReason = 'fx' AND deletedAt IS NULL`,
          )
          .all<{ ownerId: string }>();
        return results.map(({ ownerId }) => ownerId);
      }),
  };
}
