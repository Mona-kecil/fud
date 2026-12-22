import { Effect } from "effect";
import {
  defaultSettings,
  entities,
  keyOf,
  rowId,
  type Key,
  type RowRef,
  type StoredRow,
} from "../core/commit.ts";
import type { Change, ChangeId, Entity, Row } from "../core/model.ts";
import {
  CurrentOwner,
  pageSize,
  type Adapter,
  type Page,
  type Rate,
  type RateCache,
} from "../core/services.ts";
import { makeMemoryMailboxes, type Connection } from "./memory-mailboxes.ts";

type Owned = {
  readonly rows: Map<string, StoredRow>;
  readonly changes: Change[];
  readonly grants: Map<string, "read" | "write" | "revoked">;
};

/** SQLite orders text by code point; JavaScript's `<` orders by UTF-16 unit. */
function compareText(a: string, b: string): number {
  const left = [...a];
  const right = [...b];
  for (let index = 0; index < Math.min(left.length, right.length); index++) {
    const difference = left[index]!.codePointAt(0)! - right[index]!.codePointAt(0)!;
    if (difference) return difference;
  }
  return left.length - right.length;
}

const compareKeys = (a: Key, b: Key) => {
  for (let index = 0; index < a.length; index++) {
    const left = a[index]!;
    const right = b[index]!;
    const difference =
      typeof left === "number" && typeof right === "number"
        ? left - right
        : compareText(String(left), String(right));
    if (difference) return difference;
  }
  return 0;
};

const page = <Item, Cursor>(
  items: ReadonlyArray<Item>,
  limit: number | undefined,
  cursorOf: (item: Item) => Cursor,
): Page<Item, Cursor> => {
  const size = pageSize(limit);
  const shown = items.slice(0, size);
  return { items: shown, next: items.length > size ? cursorOf(shown.at(-1)!) : null };
};

export function makeMemory() {
  const owners = new Map<string, Owned>();
  const ownedBy = (id: string) => {
    let owned = owners.get(id);
    if (!owned) {
      owned = { rows: new Map(), changes: [], grants: new Map() };
      owners.set(id, owned);
    }
    return owned;
  };
  const owned = <A>(use: (state: Owned) => A) =>
    Effect.gen(function* () {
      const { id } = yield* CurrentOwner;
      return structuredClone(use(ownedBy(id)));
    });

  const all = <E extends Entity>(state: Owned, entity: E): Row<E>[] =>
    [...state.rows.values()]
      .filter((stored) => stored.entity === entity)
      .map((stored) => stored.row as Row<E>)
      .sort((a, b) => compareKeys(keyOf(entity, a), keyOf(entity, b)));

  const idOf = ({ entity, key }: RowRef) => rowId(entity, key);

  const mail = makeMemoryMailboxes(() =>
    [...owners]
      .filter(([, state]) =>
        all(state, "transaction").some(
          (row) => row.pendingReason === "fx" && row.deletedAt === null,
        ),
      )
      .map(([id]) => id),
  );

  const rates = new Map<string, Rate>();
  const unserved = new Map<string, number>();
  const rateCache: RateCache = {
    get: (currency, date) => Effect.sync(() => rates.get(`${currency} ${date}`) ?? null),
    // The first rate stored for a day stays: a filed year never changes.
    put: (currency, date, rate) =>
      Effect.sync(() => {
        const key = `${currency} ${date}`;
        if (!rates.has(key)) rates.set(key, { ...rate });
      }),
    unservedAt: (currency) => Effect.sync(() => unserved.get(currency) ?? null),
    markUnserved: (currency, at) => Effect.sync(() => void unserved.set(currency, at)),
  };

  const adapter: Adapter = {
    load: (request) =>
      owned((state) => {
        const found = new Map<string, StoredRow>();
        const add = (stored: StoredRow) =>
          found.set(rowId(stored.entity, keyOf(stored.entity, stored.row)), stored);
        const wanted = new Set(request.keys.map(idOf));
        const uniques = new Set(
          request.uniques.map(({ entity, value }) => rowId(entity, value)),
        );
        for (const [id, stored] of state.rows) {
          const unique = entities[stored.entity].unique(stored.row as never);
          const pending =
            request.pending &&
            stored.entity === "transaction" &&
            stored.row.status === "pending" &&
            stored.row.deletedAt === null;
          if (
            wanted.has(id) ||
            pending ||
            request.all.includes(stored.entity) ||
            (unique && uniques.has(rowId(stored.entity, unique)))
          )
            add(stored);
        }
        const { touched } = request;
        const touchedIds = new Set(touched?.rows.map(idOf));
        const later = touched
          ? state.changes
              .slice(touched.since)
              .find((change) =>
                change.entries.some((entry) =>
                  touchedIds.has(rowId(entry.entity, keyOf(entry.entity, entry.after))),
                ),
              )
          : undefined;
        return {
          head: state.changes.length,
          rows: [...found.values()],
          change: request.change === null ? null : (state.changes[request.change - 1] ?? null),
          later: later?.id ?? null,
        };
      }),

    append: ({ seq, actor, at, undoes, entries, guard }) =>
      Effect.flatMap(CurrentOwner, ({ id: ownerId }) => owned((state) => {
        if (seq !== state.changes.length + 1) return "seqTaken";
        if (
          guard.gmailConnectionId !== null &&
          mail.connectionOf(ownerId) !== guard.gmailConnectionId
        )
          return "guardFailed";
        if (guard.consentId !== null && state.grants.get(guard.consentId) !== "write")
          return "guardFailed";
        const change = structuredClone({ id: seq, actor, at, undoes, entries });
        state.changes.push(change);
        for (const { entity, after } of change.entries)
          state.rows.set(rowId(entity, keyOf(entity, after)), {
            entity,
            row: after,
          } as StoredRow);
        return "written";
      })),

    transactions: ({ from, before, payeeKey, status, includeDeleted, after, limit }) =>
      owned((state) => {
        const newestFirst = (
          a: { occurredAt: number; id: string },
          b: { occurredAt: number; id: string },
        ) => b.occurredAt - a.occurredAt || compareText(b.id, a.id);
        const matching = all(state, "transaction")
          .filter(
            (row) =>
              (from === undefined || row.occurredAt >= from) &&
              (before === undefined || row.occurredAt < before) &&
              (payeeKey === undefined || row.payeeKey === payeeKey) &&
              (status === undefined || row.status === status) &&
              (includeDeleted || row.deletedAt === null) &&
              (after === undefined || newestFirst(after, row) < 0),
          )
          .sort(newestFirst);
        return page(matching, limit, ({ occurredAt, id }) => ({ occurredAt, id }));
      }),
    payees: ({ after, limit }) =>
      owned((state) =>
        page(
          all(state, "payee").filter(
            (row) => after === undefined || compareText(row.key, after) > 0,
          ),
          limit,
          (row) => row.key,
        ),
      ),
    changes: ({ after, limit }) =>
      owned((state) =>
        page<Change, ChangeId>(
          state.changes.slice(0, after === undefined ? undefined : after - 1).reverse(),
          limit,
          (change) => change.id,
        ),
      ),
    categories: () => owned((state) => all(state, "category")),
    accounts: () => owned((state) => all(state, "account")),
    balances: () => owned((state) => all(state, "balance")),
    dismissals: () => owned((state) => all(state, "dismissal")),
    taxYears: () => owned((state) => all(state, "taxYear")),
    settings: () => owned((state) => all(state, "settings")[0] ?? defaultSettings),
    source: (id) =>
      owned((state) => (state.rows.get(rowId("source", [id]))?.row as Row<"source">) ?? null),
    sourcesById: (ids) =>
      owned((state) => all(state, "source").filter((row) => ids.includes(row.id))),
    basis: () =>
      owned((state) => ({
        head: state.changes.length,
        settings: all(state, "settings")[0] ?? defaultSettings,
        categories: all(state, "category"),
        accounts: all(state, "account"),
        taxYears: all(state, "taxYear"),
      })),
    knownMessages: (mailbox, ids) =>
      owned((state) =>
        all(state, "source").flatMap(({ source }) =>
          source.kind === "gmail" && source.mailbox === mailbox && ids.includes(source.messageId)
            ? [source.messageId]
            : [],
        ),
      ),

    nearby: ({ windows, payeeKeys }) =>
      owned((state) => {
        const transactions = all(state, "transaction");
        return {
          rows: transactions.filter((row) =>
            windows.some(({ from, before }) => row.occurredAt >= from && row.occurredAt < before),
          ),
          payees: all(state, "payee").filter((row) => payeeKeys.includes(row.key)),
        };
      }),
  };

  return {
    adapter,
    rates: rateCache,
    mailboxes: mail.mailboxes,
    connectMailbox: (owner: string, connection: Connection) => mail.connect(owner, connection),
    connectGmail: (owner: string, id: string) =>
      mail.connect(owner, {
        connectionId: id,
        emailAddress: "me@example.test",
        consentFrom: 0,
        tokens: "sealed",
      }),
    disconnectGmail: (owner: string) => mail.disconnect(owner),
    grant: (owner: string, consentId: string, access: "read" | "write") => {
      ownedBy(owner).grants.set(consentId, access);
    },
    revoke: (owner: string, consentId: string) => {
      ownedBy(owner).grants.set(consentId, "revoked");
    },
  };
}
