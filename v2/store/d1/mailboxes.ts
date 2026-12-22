// `Mailboxes` on D1. Each call is one statement: a Worker invocation gets 50.
import type { D1Database } from "@cloudflare/workers-types";
import { Clock, Effect, Schema } from "effect";
import { StoreError } from "../../core/commit.ts";
import {
  dueAfterMs,
  leaseMs,
  passedCap,
  type Lease,
  type Mailbox,
  type MailboxesShape,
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
  refusals: json(Schema.Record(Schema.String, Schema.Int)),
  runId: Schema.NullOr(Schema.String),
  runFrom: Schema.NullOr(Schema.Int),
  runThrough: Schema.NullOr(Schema.Int),
  runSenders: Schema.NullOr(json(Schema.Array(Sender))),
  pageToken: Schema.NullOr(Schema.String),
  pass: Schema.Int,
  found: Schema.Int,
  passed: json(Schema.Array(Schema.String)),
  currentId: Schema.NullOr(Schema.String),
  tries: Schema.Int,
  retryAt: Schema.Int,
});
const decodeRow = Schema.decodeUnknownSync(Row);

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
          passed: row.passed,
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
    refusals: row.refusals,
    run,
    current: row.currentId === null ? null : { id: row.currentId, tries: row.tries },
    retryAt: row.retryAt,
  };
}

/** `?1` is now and `?2` the latest finish that is due again. */
const due = `leaseUntil <= ?1 AND retryAt <= ?1 AND lastError IS NOT 'reconnect'
  AND (runId IS NOT NULL OR lastImportedAt IS NULL OR lastImportedAt <= ?2)`;

const freed = "leaseToken = NULL, leaseUntil = 0";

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
  const write = (operation: string, lease: Lease, set: string, ...values: unknown[]) =>
    owned(operation, async (ownerId) => {
      const { meta } = await db
        .prepare(
          `UPDATE gmailConnections SET ${set} WHERE ownerId = ?1 AND id = ?2 AND leaseToken = ?3`,
        )
        .bind(ownerId, lease.connectionId, lease.token, ...values)
        .run();
      return meta.changes > 0;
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
            `UPDATE gmailConnections SET leaseToken = ?5, leaseUntil = ?6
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
         pageToken = NULL, pass = 1, found = 0, passed = '[]'`,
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

    refuse: (lease, messageId, refusedDomain) =>
      write(
        "mailbox.refuse",
        lease,
        `passed = json_insert(
           CASE WHEN json_array_length(passed) >= ${passedCap} THEN json_remove(passed, '$[0]')
             ELSE passed END,
           '$[#]', ?4),
         refusals = CASE WHEN ?5 IS NULL THEN refusals ELSE json_set(refusals, '$."' || ?5 || '"',
           COALESCE(json_extract(refusals, '$."' || ?5 || '"'), 0) + 1) END,
         currentId = NULL, tries = 0, retryAt = 0, lastError = NULL, ${freed}`,
        messageId,
        refusedDomain,
      ),

    recorded: (lease) =>
      write(
        "mailbox.recorded",
        lease,
        `currentId = NULL, tries = 0, retryAt = 0, found = 1, lastError = NULL, ${freed}`,
      ),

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
        const { meta } = await db
          .prepare(
            `UPDATE gmailConnections SET
               syncedThrough = MAX(syncedThrough, runThrough),
               readSenders = runSenders,
               lookedBackAt = CASE WHEN ?5 THEN runThrough ELSE lookedBackAt END,
               lastImportedAt = ?4, lastError = NULL,
               runId = NULL, runFrom = NULL, runThrough = NULL, runSenders = NULL,
               pageToken = NULL, pass = 0, found = 0, passed = '[]',
               currentId = NULL, tries = 0, retryAt = 0, ${freed}
             WHERE ownerId = ?1 AND id = ?2 AND leaseToken = ?3 AND runId IS NOT NULL`,
          )
          .bind(ownerId, lease.connectionId, lease.token, now, lookedBack ? 1 : 0)
          .run();
        return meta.changes > 0;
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
