// `Mailboxes` in memory, for tests. It follows store/d1/mailboxes.ts rule for rule.
import { Clock, Effect } from "effect";
import {
  dueAfterMs,
  leaseMs,
  retryWaits,
  type Failure,
  type Lease,
  type Mailbox,
  type MailboxesShape,
} from "../core/mailboxes.ts";
import { CurrentOwner } from "../core/services.ts";

/** What a new connection says. The rest starts empty. */
export type Connection = Pick<Mailbox, "connectionId" | "emailAddress" | "consentFrom" | "tokens"> &
  Partial<Pick<Mailbox, "syncedThrough" | "lastImportedAt" | "readSenders" | "lookedBackAt">>;

type Stored = Mailbox & { readonly lease: { readonly token: string; readonly until: number } | null };

const fresh = (connection: Connection): Stored => ({
  syncedThrough: connection.consentFrom,
  lastImportedAt: null,
  lastError: null,
  lookedBackAt: 0,
  readSenders: [],
  run: null,
  current: null,
  retryAt: 0,
  ...connection,
  lease: null,
});

const isDue = (box: Stored, now: number) =>
  (box.lease?.until ?? 0) <= now &&
  box.retryAt <= now &&
  box.lastError !== "reconnect" &&
  (box.run !== null || box.lastImportedAt === null || box.lastImportedAt <= now - dueAfterMs);

const shown = ({ lease: _lease, ...mailbox }: Stored): Mailbox => structuredClone(mailbox);

/** A dealt-with email needs no count and no wait. */
const settled = { current: null, retryAt: 0, lastError: null, lease: null } as const;

/** A row of mailSkips. */
type Skip = {
  readonly reason: Failure | "refused" | "passed";
  readonly domain: string | null;
  readonly tries: number;
  readonly nextTryAt: number | null;
  readonly at: number;
  /** The one run that remembers it. */
  readonly runId: string | null;
};

const isSetAside = (row: Skip): row is Skip & { readonly reason: Failure } =>
  row.reason !== "refused" && row.reason !== "passed";

/** Ascending, then by id, as D1 orders them. */
const byThen =
  (key: (row: Skip) => number) =>
  ([a, rowA]: [string, Skip], [b, rowB]: [string, Skip]) =>
    key(rowA) - key(rowB) || (a < b ? -1 : a > b ? 1 : 0);

/** What the mailboxes read from the record. */
export type TheRecord = {
  readonly awaitingRates: () => ReadonlyArray<string>;
  /** The ids with a source from this mailbox. */
  readonly sourced: (ownerId: string, mailbox: string) => ReadonlyArray<string>;
};

export function makeMemoryMailboxes(record: TheRecord) {
  const boxes = new Map<string, Stored>();
  const skips = new Map<string, Map<string, Skip>>();
  let leases = 0;

  const skipsOf = (ownerId: string) => {
    const rows = skips.get(ownerId) ?? new Map<string, Skip>();
    skips.set(ownerId, rows);
    return rows;
  };

  const owned = <A>(use: (ownerId: string, now: number) => A) =>
    Effect.gen(function* () {
      const { id } = yield* CurrentOwner;
      const now = yield* Clock.currentTimeMillis;
      return use(id, now);
    });

  /** `change` returns null to write nothing. */
  const write = (lease: Lease, change: (box: Stored, now: number) => Stored | null) =>
    owned((ownerId, now) => {
      const box = boxes.get(ownerId);
      if (box?.connectionId !== lease.connectionId || box.lease?.token !== lease.token)
        return false;
      const next = change(box, now);
      if (next) boxes.set(ownerId, structuredClone(next));
      return next !== null;
    });

  /** Keeps a row for an email with no source and gives the mailbox back. */
  const skip = (
    lease: Lease,
    messageId: string,
    reason: Skip["reason"],
    domain: string | null,
  ) =>
    owned((ownerId, now) => {
      const box = boxes.get(ownerId);
      if (box?.connectionId !== lease.connectionId || box.lease?.token !== lease.token)
        return false;
      const rows = skipsOf(ownerId);
      const before = rows.get(messageId);
      const scheduled = reason !== "refused" && reason !== "passed";
      const kept = scheduled && before !== undefined && before.reason !== "passed";
      rows.set(messageId, {
        reason,
        domain,
        tries: kept ? before.tries : 0,
        nextTryAt: kept ? before.nextTryAt : scheduled ? now + retryWaits[0]! : null,
        at: before?.at ?? now,
        runId: reason === "passed" ? (box.run?.id ?? null) : null,
      });
      boxes.set(ownerId, { ...box, ...settled });
      return true;
    });

  const mailboxes: MailboxesShape = {
    find: () =>
      owned((ownerId) => {
        const box = boxes.get(ownerId);
        return box ? shown(box) : null;
      }),
    claim: (connectionId) =>
      owned((ownerId, now) => {
        const box = boxes.get(ownerId);
        if (box?.connectionId !== connectionId || !isDue(box, now)) return null;
        const token = `lease-${++leases}`;
        const claimed = { ...box, lease: { token, until: now + leaseMs } };
        boxes.set(ownerId, claimed);
        return { lease: { connectionId, token }, mailbox: shown(claimed) };
      }),
    held: (lease) => write(lease, (box) => box),
    begin: (lease, plan) =>
      write(lease, (box) => ({
        ...box,
        run: { ...plan, pageToken: null, pass: 1, found: false },
      })),
    renewTokens: (lease, sealed) => write(lease, (box) => ({ ...box, tokens: sealed })),
    countTry: (lease, id, tries, retryAt) =>
      write(lease, (box) => ({ ...box, current: { id, tries }, retryAt })),
    dealt: (lease, mailbox, ids) =>
      owned((ownerId) => {
        const box = boxes.get(ownerId);
        const rows = box?.connectionId === lease.connectionId ? skipsOf(ownerId) : null;
        const sourced = new Set(record.sourced(ownerId, mailbox));
        return [...new Set(ids)].filter((id) => {
          const row = rows?.get(id);
          return sourced.has(id) || (!!row && (row.runId === null || row.runId === box?.run?.id));
        });
      }),
    dueRetry: (lease, by) =>
      owned((ownerId) => {
        if (boxes.get(ownerId)?.connectionId !== lease.connectionId) return null;
        const [first] = [...skipsOf(ownerId)]
          .filter(([, row]) => row.nextTryAt !== null && row.nextTryAt <= by)
          .sort(byThen((row) => row.nextTryAt!));
        if (!first) return null;
        const [messageId, { tries, nextTryAt }] = first;
        return { messageId, tries, nextTryAt };
      }),
    reschedule: (lease, messageId, tries, nextTryAt) =>
      owned((ownerId) => {
        const box = boxes.get(ownerId);
        const row = skipsOf(ownerId).get(messageId);
        if (box?.connectionId !== lease.connectionId || box.lease?.token !== lease.token)
          return false;
        if (!row) return false;
        skipsOf(ownerId).set(messageId, { ...row, tries, nextTryAt });
        return true;
      }),
    pass: (lease, messageId) => skip(lease, messageId, "passed", null),
    refuse: (lease, messageId, domain) => skip(lease, messageId, "refused", domain),
    setAside: (lease, messageId, reason) => skip(lease, messageId, reason, null),
    recorded: (lease) =>
      write(lease, (box) => ({
        ...box,
        ...settled,
        run: box.run && { ...box.run, found: true },
      })),
    forget: (lease, messageId) =>
      owned((ownerId) => {
        const box = boxes.get(ownerId);
        if (box?.connectionId !== lease.connectionId || box.lease?.token !== lease.token)
          return false;
        skipsOf(ownerId).delete(messageId);
        boxes.set(ownerId, { ...box, ...settled });
        return true;
      }),
    turnPage: (lease, pageToken, again = false) =>
      write(lease, (box) => ({
        ...box,
        run: box.run && {
          ...box.run,
          pageToken,
          ...(again ? { pass: box.run.pass + 1, found: false } : {}),
        },
        lastError: null,
        lease: null,
      })),
    finish: (lease, lookedBack) =>
      owned((ownerId, now) => {
        const box = boxes.get(ownerId);
        if (box?.connectionId !== lease.connectionId || box.lease?.token !== lease.token)
          return false;
        if (box.run === null) return false;
        const rows = skipsOf(ownerId);
        for (const [id, row] of rows) if (row.runId !== null) rows.delete(id);
        boxes.set(ownerId, {
          ...box,
          ...settled,
          syncedThrough: Math.max(box.syncedThrough, box.run.through),
          readSenders: structuredClone(box.run.senders),
          lookedBackAt: lookedBack ? box.run.through : box.lookedBackAt,
          lastImportedAt: now,
          run: null,
        });
        return true;
      }),
    fail: (lease, error, count) =>
      write(lease, (box) => ({
        ...box,
        lastError: error,
        current: box.current && count ? { ...box.current, tries: count.tries } : box.current,
        retryAt: count?.retryAt ?? box.retryAt,
        lease: null,
      })),
    setAsides: () =>
      owned((ownerId) =>
        [...skipsOf(ownerId)]
          .sort(byThen((row) => row.at))
          .flatMap(([messageId, row]) =>
            isSetAside(row)
              ? [
                  {
                    messageId,
                    reason: row.reason,
                    tries: row.tries,
                    nextTryAt: row.nextTryAt,
                    at: row.at,
                  },
                ]
              : [],
          ),
      ),
    refusals: () =>
      owned((ownerId) => {
        const counts: { [domain: string]: number } = {};
        for (const { reason, domain } of skipsOf(ownerId).values())
          if (reason === "refused" && domain !== null) counts[domain] = (counts[domain] ?? 0) + 1;
        return counts;
      }),
    retry: (messageId) =>
      owned((ownerId, now) => {
        const row = skipsOf(ownerId).get(messageId);
        if (!row || !isSetAside(row)) return false;
        skipsOf(ownerId).set(messageId, { ...row, tries: 0, nextTryAt: now });
        return true;
      }),
    due: () =>
      Effect.map(Clock.currentTimeMillis, (now) =>
        [...boxes]
          .filter(([, box]) => isDue(box, now))
          .sort(([, a], [, b]) => (a.lastImportedAt ?? 0) - (b.lastImportedAt ?? 0))
          .slice(0, 100)
          .map(([ownerId, { connectionId }]) => ({ ownerId, connectionId })),
      ),
    awaitingRates: () => Effect.sync(record.awaitingRates),
  };

  return {
    mailboxes,
    connect: (ownerId: string, connection: Connection) => {
      if (boxes.get(ownerId)?.connectionId !== connection.connectionId) skips.delete(ownerId);
      boxes.set(ownerId, fresh(connection));
    },
    disconnect: (ownerId: string) => {
      boxes.delete(ownerId);
      skips.delete(ownerId);
    },
    connectionOf: (ownerId: string) => boxes.get(ownerId)?.connectionId ?? null,
  };
}
