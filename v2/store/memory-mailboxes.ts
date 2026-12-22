// `Mailboxes` in memory, for tests. It follows store/d1/mailboxes.ts rule for rule.
import { Clock, Effect } from "effect";
import {
  dueAfterMs,
  leaseMs,
  passedCap,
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
  refusals: {},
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

export function makeMemoryMailboxes(awaitingRates: () => ReadonlyArray<string>) {
  const boxes = new Map<string, Stored>();
  let leases = 0;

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
        run: { ...plan, pageToken: null, pass: 1, found: false, passed: [] },
      })),
    renewTokens: (lease, sealed) => write(lease, (box) => ({ ...box, tokens: sealed })),
    countTry: (lease, id, tries, retryAt) =>
      write(lease, (box) => ({ ...box, current: { id, tries }, retryAt })),
    refuse: (lease, messageId, refusedDomain) =>
      write(lease, (box) => ({
        ...box,
        run: box.run && {
          ...box.run,
          passed: [...box.run.passed, messageId].slice(-passedCap),
        },
        refusals:
          refusedDomain === null
            ? box.refusals
            : { ...box.refusals, [refusedDomain]: (box.refusals[refusedDomain] ?? 0) + 1 },
        current: null,
        retryAt: 0,
        lastError: null,
        lease: null,
      })),
    recorded: (lease) =>
      write(lease, (box) => ({
        ...box,
        run: box.run && { ...box.run, found: true },
        current: null,
        retryAt: 0,
        lastError: null,
        lease: null,
      })),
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
      write(lease, (box, now) =>
        box.run === null
          ? null
          : {
              ...box,
              syncedThrough: Math.max(box.syncedThrough, box.run.through),
              readSenders: box.run.senders,
              lookedBackAt: lookedBack ? box.run.through : box.lookedBackAt,
              lastImportedAt: now,
              lastError: null,
              run: null,
              current: null,
              retryAt: 0,
              lease: null,
            },
      ),
    fail: (lease, error, count) =>
      write(lease, (box) => ({
        ...box,
        lastError: error,
        current: box.current && count ? { ...box.current, tries: count.tries } : box.current,
        retryAt: count?.retryAt ?? box.retryAt,
        lease: null,
      })),
    due: () =>
      Effect.map(Clock.currentTimeMillis, (now) =>
        [...boxes]
          .filter(([, box]) => isDue(box, now))
          .sort(([, a], [, b]) => (a.lastImportedAt ?? 0) - (b.lastImportedAt ?? 0))
          .slice(0, 100)
          .map(([ownerId, { connectionId }]) => ({ ownerId, connectionId })),
      ),
    awaitingRates: () => Effect.sync(awaitingRates),
  };

  return {
    mailboxes,
    connect: (ownerId: string, connection: Connection) => {
      boxes.set(ownerId, fresh(connection));
    },
    disconnect: (ownerId: string) => {
      boxes.delete(ownerId);
    },
    connectionOf: (ownerId: string) => boxes.get(ownerId)?.connectionId ?? null,
  };
}
