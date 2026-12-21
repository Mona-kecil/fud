import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import { Effect, Schema } from "effect";
import {
  defaultSettings,
  keyOf,
  StoreError,
  type AppendOutcome,
  type LoadRequest,
  type StoredRow,
} from "../../core/commit.ts";
import {
  Account,
  Category,
  Change,
  ChangeId,
  Dismissal,
  Payee,
  Settings,
  SourceRecord,
  TaxYear,
  Transaction,
  YearEndBalance,
  type Entity,
  type Row,
} from "../../core/model.ts";
import { CurrentOwner, pageSize, type Adapter, type Page } from "../../core/services.ts";

type Column = {
  readonly name: string;
  /** Where the value sits in the row. */
  readonly path: ReadonlyArray<string>;
  readonly as: "value" | "bool" | "json";
};

const column = (name: string, as: Column["as"] = "value", path = name): Column => ({
  name,
  as,
  path: path.split("."),
});
const columns = (...names: ReadonlyArray<string | Column>) =>
  names.map((name) => (typeof name === "string" ? column(name) : name));

type Table = {
  readonly name: string;
  readonly schema: Schema.ConstraintDecoder<Row>;
  readonly key: ReadonlyArray<string>;
  readonly unique: ReadonlyArray<string>;
  readonly columns: ReadonlyArray<Column>;
};

export const tables: Readonly<Record<Entity, Table>> = {
  source: {
    name: "sources",
    schema: SourceRecord,
    key: ["id"],
    unique: ["mailbox", "messageId"],
    columns: columns("id", column("source", "json"), column("extraction", "json"), "createdAt"),
  },
  transaction: {
    name: "transactions",
    schema: Transaction,
    key: ["id"],
    unique: ["reference"],
    columns: columns(
      "id",
      "sourceId",
      "itemIndex",
      "status",
      "pendingReason",
      "occurredAt",
      column("amount", "value", "money.amount"),
      column("currency", "value", "money.currency"),
      column("idr", "json"),
      "direction",
      "payeeKey",
      "counterparty",
      "accountId",
      "categoryOverrideId",
      "reference",
      column("bankTransfer", "bool"),
      "note",
      "deletedAt",
    ),
  },
  category: {
    name: "categories",
    schema: Category,
    key: ["id"],
    unique: [],
    columns: columns(
      "id",
      "label",
      "kind",
      "taxKind",
      column("inRepeatingPayments", "bool"),
      "archivedAt",
    ),
  },
  account: {
    name: "accounts",
    schema: Account,
    key: ["id"],
    unique: [],
    columns: columns("id", "institutionText", "last4", "label", "archivedAt"),
  },
  payee: {
    name: "payees",
    schema: Payee,
    key: ["key"],
    unique: [],
    columns: columns("key", "categoryId", "suggestedCategoryId"),
  },
  balance: {
    name: "balances",
    schema: YearEndBalance,
    key: ["accountId", "year"],
    unique: [],
    columns: columns("accountId", "year", "amount"),
  },
  dismissal: {
    name: "dismissals",
    schema: Dismissal,
    key: ["payeeKey", "currency", "direction", "amount"],
    unique: [],
    columns: columns("payeeKey", "currency", "direction", "amount", "endedAt"),
  },
  taxYear: {
    name: "taxYears",
    schema: TaxYear,
    key: ["year"],
    unique: [],
    columns: columns("year", "lockedAt"),
  },
  settings: {
    name: "settings",
    schema: Settings,
    key: [],
    unique: [],
    columns: columns("zone", "transferCheckMinIdr"),
  },
};

const entityNames = Object.keys(tables) as Entity[];

type Flat = Record<string, unknown>;

const quoted = (names: ReadonlyArray<string>) => names.map((name) => `"${name}"`).join(", ");
const picked = (table: Table) => quoted(table.columns.map(({ name }) => name));
const extracted = (count: number) =>
  Array.from({ length: count }, (_, index) => `value ->> ${index}`).join(", ");

/** Carries no message, since a decode error quotes the stored value. */
class BadRow extends Error {}

const decoding = <A>(decode: () => A): A => {
  try {
    return decode();
  } catch {
    throw new BadRow();
  }
};

const causeText = (cause: unknown) => {
  if (cause instanceof BadRow) return "a stored row does not match its schema";
  if (!(cause instanceof Error)) return "the database call failed";
  if (cause.message.startsWith("D1_")) return cause.message;
  const { code } = (cause.cause ?? cause) as { code?: unknown };
  return `the database call failed: ${cause.name}${typeof code === "string" ? ` ${code}` : ""}`;
};

function decodeRow<E extends Entity>(entity: E, flat: Flat): Row<E> {
  const table = tables[entity];
  const nested: Flat = {};
  for (const { name, path, as } of table.columns) {
    const stored = flat[name];
    const value =
      as === "bool" && (stored === 0 || stored === 1)
        ? stored === 1
        : as === "json" && typeof stored === "string"
          ? JSON.parse(stored)
          : stored;
    let target = nested;
    for (const step of path.slice(0, -1)) target = (target[step] ??= {}) as Flat;
    target[path.at(-1)!] = value;
  }
  return Schema.decodeUnknownSync(table.schema)(nested) as Row<E>;
}

function groupBy<Item, Key>(items: ReadonlyArray<Item>, keyOfItem: (item: Item) => Key) {
  const groups = new Map<Key, Item[]>();
  for (const item of items) {
    const group = groups.get(keyOfItem(item));
    if (group) group.push(item);
    else groups.set(keyOfItem(item), [item]);
  }
  return groups;
}

const decodeChange = Schema.decodeUnknownSync(Change);

type ChangeRecord = { seq: number; actor: string; at: number; undoes: number | null };
type EntryRecord = { seq: number; entity: string; before: string | null; after: string };

const changesFrom = (changes: ReadonlyArray<Flat>, entries: ReadonlyArray<Flat>): Change[] => {
  const bySeq = groupBy(entries as ReadonlyArray<EntryRecord>, (entry) => entry.seq);
  return (changes as ReadonlyArray<ChangeRecord>).map(({ seq, actor, at, undoes }) =>
    decodeChange({
      id: seq,
      actor: JSON.parse(actor),
      at,
      undoes,
      entries: (bySeq.get(seq) ?? []).map(({ entity, before, after }) => ({
        entity,
        before: before === null ? null : JSON.parse(before),
        after: JSON.parse(after),
      })),
    }),
  );
};

export function makeD1(db: D1Database): Adapter {
  const statement = (sql: string, ...binds: ReadonlyArray<unknown>) =>
    db.prepare(sql).bind(...binds);

  const attempt = <A>(operation: string, use: (ownerId: string) => Promise<A>) =>
    Effect.gen(function* () {
      const { id } = yield* CurrentOwner;
      return yield* Effect.tryPromise({
        try: () => use(id),
        catch: (cause) => new StoreError({ operation, detail: causeText(cause) }),
      });
    });

  const batch = async (statements: D1PreparedStatement[]) =>
    (await db.batch<Flat>(statements)).map((result) => result.results);

  const select = <E extends Entity>(operation: string, entity: E, rest: string, ...binds: unknown[]) =>
    attempt(operation, async (ownerId) => {
      const table = tables[entity];
      const { results } = await statement(
        `SELECT ${picked(table)} FROM ${table.name} WHERE ownerId = ?1 ${rest}`,
        ownerId,
        ...binds,
      ).all<Flat>();
      return decoding(() => results.map((flat) => decodeRow(entity, flat)));
    });

  /** At most one statement per table, however many rows the request names. */
  function rowsStatement(ownerId: string, entity: Entity, request: LoadRequest) {
    const table = tables[entity];
    const base = `SELECT ${picked(table)} FROM ${table.name} WHERE ownerId = ?1`;
    if (request.all.includes(entity)) return statement(base, ownerId);
    const parts: string[] = [];
    const binds: string[] = [];
    const match = (names: ReadonlyArray<string>, values: ReadonlyArray<unknown>) => {
      if (!values.length) return;
      binds.push(JSON.stringify(values));
      const present = names.map((name) => `AND "${name}" IS NOT NULL`).join(" ");
      parts.push(
        `${base} AND (${quoted(names)}) IN (SELECT ${extracted(names.length)} FROM json_each(?${binds.length + 1})) ${present}`,
      );
    };
    const of = <A extends { entity: Entity }>(list: ReadonlyArray<A>) =>
      list.filter((item) => item.entity === entity);
    match(
      table.key,
      of(request.keys).map(({ key }) => key),
    );
    match(
      table.unique,
      of(request.uniques).map(({ value }) => value),
    );
    if (request.pending && entity === "transaction")
      parts.push(`${base} AND status = 'pending' AND deletedAt IS NULL`);
    return parts.length ? statement(parts.join(" UNION "), ownerId, ...binds) : null;
  }

  const load: Adapter["load"] = (request) =>
    attempt("load", async (ownerId) => {
      const statements = [
        statement("SELECT COALESCE(MAX(seq), 0) AS head FROM changes WHERE ownerId = ?1", ownerId),
      ];
      const wanted: Entity[] = [];
      for (const entity of entityNames) {
        const found = rowsStatement(ownerId, entity, request);
        if (!found) continue;
        wanted.push(entity);
        statements.push(found);
      }
      const { touched, change } = request;
      if (touched)
        statements.push(
          statement(
            `SELECT MIN(seq) AS seq FROM changeEntries WHERE ownerId = ?1 AND seq > ?2
             AND (entity, "key") IN (SELECT ${extracted(2)} FROM json_each(?3))`,
            ownerId,
            touched.since,
            JSON.stringify(touched.rows.map(({ entity, key }) => [entity, JSON.stringify(key)])),
          ),
        );
      if (change !== null)
        statements.push(
          statement(
            "SELECT seq, actor, at, undoes FROM changes WHERE ownerId = ?1 AND seq = ?2",
            ownerId,
            change,
          ),
          statement(
            `SELECT seq, entity, "before", "after" FROM changeEntries WHERE ownerId = ?1 AND seq = ?2 ORDER BY n`,
            ownerId,
            change,
          ),
        );

      const [head, ...results] = await batch(statements);
      const rows = decoding(() =>
        wanted.flatMap((entity) =>
          results.shift()!.map((flat) => ({ entity, row: decodeRow(entity, flat) }) as StoredRow),
        ),
      );
      const later = touched ? (results.shift()![0]!["seq"] as number | null) : null;
      const [found] = change === null ? [] : decoding(() => changesFrom(results[0]!, results[1]!));
      return {
        head: head![0]!["head"] as number,
        rows,
        change: found ?? null,
        later: later === null ? null : ChangeId.make(later),
      };
    });

  const append: Adapter["append"] = ({ seq, actor, at, undoes, entries, guard }) =>
    Effect.gen(function* () {
      const { id: ownerId } = yield* CurrentOwner;
      const statements = [
        statement(
          `INSERT INTO changes (ownerId, seq, actor, at, undoes)
           SELECT ?1, ?2, ?3, ?4, ?5
           WHERE (?6 IS NULL OR EXISTS (SELECT 1 FROM gmailConnections WHERE ownerId = ?1 AND id = ?6))
             AND (?7 IS NULL OR EXISTS (
               SELECT 1 FROM mcpGrants WHERE ownerId = ?1 AND consentId = ?7 AND access = 'write'))`,
          ownerId,
          seq,
          JSON.stringify(actor),
          at,
          undoes,
          guard.gmailConnectionId,
          guard.consentId,
        ),
        // Before the rows: a dead guard under a taken number must collide here and write nothing.
        statement(
          `INSERT INTO changeEntries (ownerId, seq, n, entity, "key", "before", "after")
           SELECT ?1, ?2, "key", value ->> 'entity', value ->> 'key', value ->> 'before', value ->> 'after'
           FROM json_each(?3)`,
          ownerId,
          seq,
          JSON.stringify(
            entries.map((entry) => ({
              ...entry,
              key: JSON.stringify(keyOf(entry.entity, entry.after)),
            })),
          ),
        ),
      ];
      for (const [entity, group] of groupBy(entries, (entry) => entry.entity)) {
        const table = tables[entity];
        const names = table.columns.map(({ name }) => name);
        const updates = names
          .filter((name) => !table.key.includes(name))
          .map((name) => `"${name}" = excluded."${name}"`);
        statements.push(
          statement(
            `INSERT INTO ${table.name} (ownerId, ${quoted(names)})
             SELECT ?1, ${table.columns.map(({ path }) => `value ->> '$.${path.join(".")}'`).join(", ")}
             FROM json_each(?2) WHERE true
             ON CONFLICT (${quoted(["ownerId", ...table.key])}) DO UPDATE SET ${updates.join(", ")}`,
            ownerId,
            JSON.stringify(group.map((entry) => entry.after)),
          ),
        );
      }
      return yield* Effect.tryPromise({
        try: async (): Promise<AppendOutcome> => {
          await db.batch(statements);
          return "written";
        },
        catch: (cause) => new StoreError({ operation: "append", detail: String(cause) }),
      }).pipe(
        Effect.catchTag("StoreError", (error) => {
          if (/UNIQUE constraint failed: change(s|Entries)\.ownerId/.test(error.detail))
            return Effect.succeed<AppendOutcome>("seqTaken");
          if (/FOREIGN KEY constraint failed/.test(error.detail))
            return Effect.succeed<AppendOutcome>("guardFailed");
          return Effect.fail(error);
        }),
      );
    });

  const page = <Item, Cursor>(
    items: ReadonlyArray<Item>,
    size: number,
    cursorOf: (item: Item) => Cursor,
  ): Page<Item, Cursor> => {
    const shown = items.slice(0, size);
    return { items: shown, next: items.length > size ? cursorOf(shown.at(-1)!) : null };
  };

  return {
    load,
    append,
    transactions: ({ from, before, payeeKey, status, includeDeleted, after, limit }) => {
      const size = pageSize(limit);
      const binds: unknown[] = [];
      const bind = (value: unknown) => `?${binds.push(value) + 1}`;
      const where: string[] = [];
      if (from !== undefined) where.push(`AND occurredAt >= ${bind(from)}`);
      if (before !== undefined) where.push(`AND occurredAt < ${bind(before)}`);
      if (payeeKey !== undefined) where.push(`AND payeeKey = ${bind(payeeKey)}`);
      if (status !== undefined) where.push(`AND status = ${bind(status)}`);
      if (!includeDeleted) where.push("AND deletedAt IS NULL");
      if (after !== undefined)
        where.push(`AND (occurredAt, id) < (${bind(after.occurredAt)}, ${bind(after.id)})`);
      return select(
        "transactions",
        "transaction",
        `${where.join(" ")} ORDER BY occurredAt DESC, id DESC LIMIT ${bind(size + 1)}`,
        ...binds,
      ).pipe(Effect.map((rows) => page(rows, size, ({ occurredAt, id }) => ({ occurredAt, id }))));
    },
    payees: ({ after, limit }) => {
      const size = pageSize(limit);
      const since = after === undefined ? [] : [after];
      return select(
        "payees",
        "payee",
        `${since.length ? `AND "key" > ?3` : ""} ORDER BY "key" LIMIT ?2`,
        size + 1,
        ...since,
      ).pipe(Effect.map((rows) => page(rows, size, (row) => row.key)));
    },
    changes: ({ after, limit }) => {
      const size = pageSize(limit);
      return attempt("changes", async (ownerId) => {
        const binds = [ownerId, after ?? Number.MAX_SAFE_INTEGER, size + 1];
        const newest = "ownerId = ?1 AND seq < ?2 ORDER BY seq DESC LIMIT ?3";
        const [changes, entries] = await batch([
          statement(`SELECT seq, actor, at, undoes FROM changes WHERE ${newest}`, ...binds),
          statement(
            `SELECT seq, entity, "before", "after" FROM changeEntries
             WHERE ownerId = ?1 AND seq IN (SELECT seq FROM changes WHERE ${newest})
             ORDER BY seq, n`,
            ...binds,
          ),
        ]);
        return page(decoding(() => changesFrom(changes!, entries!)), size, (change) => change.id);
      });
    },
    categories: () => select("categories", "category", "ORDER BY id"),
    accounts: () => select("accounts", "account", "ORDER BY id"),
    balances: () => select("balances", "balance", "ORDER BY accountId, year"),
    dismissals: () =>
      select("dismissals", "dismissal", "ORDER BY payeeKey, currency, direction, amount"),
    taxYears: () => select("taxYears", "taxYear", "ORDER BY year"),
    settings: () =>
      select("settings", "settings", "").pipe(Effect.map(([row]) => row ?? defaultSettings)),
    source: (id) =>
      select("source", "source", "AND id = ?2", id).pipe(Effect.map(([row]) => row ?? null)),
  };
}
