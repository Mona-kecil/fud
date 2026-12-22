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
    unique: [],
    columns: columns(
      "id",
      "sourceId",
      "itemIndex",
      column("alsoSourceIds", "json"),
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
    columns: columns(
      "zone",
      "transferCheckMinIdr",
      column("ownerNames", "json"),
      column("senders", "json"),
    ),
  },
};

const entityNames = Object.keys(tables) as Entity[];

type Flat = Record<string, unknown>;

/** One part of a compound read: rows of one kind, each as a JSON array. */
type Arm = (bind: (value: unknown) => string) => string;

/** workerd refuses a compound SELECT with more terms than this. */
const compoundTerms = 5;

/** `from` defaults to the table. Names are qualified, since `json_each` has an `id` too. */
const arm =
  (kind: string, table: Table, where: Arm, from = table.name): Arm =>
  (bind) => {
    const values = table.columns.map(({ name }) => `${table.name}."${name}"`).join(", ");
    return `SELECT '${kind}' AS kind, json_array(${values}) AS "row" FROM ${from} WHERE ownerId = ?1 ${where(bind)}`;
  };

const headArm: Arm = () =>
  `SELECT 'head' AS kind, json_array(COALESCE(MAX(seq), 0)) AS "row" FROM changes WHERE ownerId = ?1`;

const everyRow: Arm = () => "";

const among =
  (names: ReadonlyArray<string>, values: ReadonlyArray<unknown>): Arm =>
  (bind) => {
    const present = names.map((name) => `AND "${name}" IS NOT NULL`).join(" ");
    return `AND (${quoted(names)}) IN (SELECT ${extracted(names.length)} FROM json_each(${bind(JSON.stringify(values))})) ${present}`;
  };

const listed =
  (name: string, values: ReadonlyArray<string>): Arm =>
  (bind) =>
    `AND "${name}" IN (SELECT value FROM json_each(${bind(JSON.stringify(values))})) AND "${name}" IS NOT NULL`;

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

  /** As many arms to a statement as workerd allows, to stay under D1's 50 per invocation. */
  function compounds(ownerId: string, arms: ReadonlyArray<Arm>): D1PreparedStatement[] {
    const made: D1PreparedStatement[] = [];
    for (let start = 0; start < arms.length; start += compoundTerms) {
      const binds: unknown[] = [];
      const bind = (value: unknown) => `?${binds.push(value) + 1}`;
      const sql = arms
        .slice(start, start + compoundTerms)
        .map((part) => part(bind))
        .join(" UNION ");
      made.push(statement(sql, ownerId, ...binds));
    }
    return made;
  }

  type Tagged = ReadonlyMap<string, ReadonlyArray<ReadonlyArray<unknown>>>;

  const tagged = (results: ReadonlyArray<ReadonlyArray<Flat>>): Tagged => {
    const found = groupBy(results.flat(), (flat) => flat["kind"] as string);
    return new Map(
      [...found].map(([kind, list]) => [
        kind,
        decoding(() => list.map((flat) => JSON.parse(flat["row"] as string) as unknown[])),
      ]),
    );
  };

  const rowsOf = <E extends Entity>(found: Tagged, kind: string, entity: E): Row<E>[] =>
    decoding(() =>
      (found.get(kind) ?? []).map((values) =>
        decodeRow(
          entity,
          Object.fromEntries(tables[entity].columns.map(({ name }, at) => [name, values[at]])),
        ),
      ),
    );

  const headOf = (found: Tagged) => found.get("head")![0]![0] as number;

  function armsFor(entity: Entity, request: LoadRequest): Arm[] {
    const table = tables[entity];
    if (request.all.includes(entity)) return [arm(entity, table, everyRow)];
    const of = <A extends { entity: Entity }>(list: ReadonlyArray<A>) =>
      list.filter((item) => item.entity === entity);
    const keys = of(request.keys).map(({ key }) => key);
    const uniques = of(request.uniques).map(({ value }) => value);
    const arms: Arm[] = [];
    if (keys.length) arms.push(arm(entity, table, among(table.key, keys)));
    if (uniques.length) arms.push(arm(entity, table, among(table.unique, uniques)));
    if (request.pending && entity === "transaction")
      arms.push(arm(entity, table, () => "AND status = 'pending' AND deletedAt IS NULL"));
    return arms;
  }

  const load: Adapter["load"] = (request) =>
    attempt("load", async (ownerId) => {
      const arms = [headArm, ...entityNames.flatMap((entity) => armsFor(entity, request))];
      const statements = compounds(ownerId, arms);
      const reads = statements.length;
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

      const results = await batch(statements);
      const found = tagged(results.splice(0, reads));
      const rows = entityNames.flatMap((entity) =>
        rowsOf(found, entity, entity).map((row) => ({ entity, row }) as StoredRow),
      );
      const later = touched ? (results.shift()![0]!["seq"] as number | null) : null;
      const [undone] = change === null ? [] : decoding(() => changesFrom(results[0]!, results[1]!));
      return {
        head: headOf(found),
        rows,
        change: undone ?? null,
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
    sourcesById: (ids) =>
      ids.length
        ? select(
            "sourcesById",
            "source",
            "AND id IN (SELECT value FROM json_each(?2))",
            JSON.stringify(ids),
          )
        : Effect.succeed([]),
    knownMessages: (mailbox, ids) =>
      attempt("knownMessages", async (ownerId) => {
        if (!ids.length) return [];
        const { results } = await statement(
          `SELECT messageId FROM sources WHERE ownerId = ?1 AND mailbox = ?2
             AND messageId IN (SELECT value FROM json_each(?3)) AND messageId IS NOT NULL`,
          ownerId,
          mailbox,
          JSON.stringify(ids),
        ).all<{ messageId: string }>();
        return results.map(({ messageId }) => messageId);
      }),

    basis: () =>
      attempt("basis", async (ownerId) => {
        const arms = [
          headArm,
          ...(["settings", "taxYear", "category", "account"] as const).map((entity) =>
            arm(entity, tables[entity], everyRow),
          ),
        ];
        const found = tagged(await batch(compounds(ownerId, arms)));
        return {
          head: headOf(found),
          settings: rowsOf(found, "settings", "settings")[0] ?? defaultSettings,
          taxYears: rowsOf(found, "taxYear", "taxYear"),
          categories: rowsOf(found, "category", "category"),
          accounts: rowsOf(found, "account", "account"),
        };
      }),
    nearby: ({ windows, payeeKeys }) =>
      attempt("nearby", async (ownerId) => {
        const { transaction, payee } = tables;
        const arms: Arm[] = [];
        if (windows.length)
          arms.push(
            arm(
              "row",
              transaction,
              () =>
                `AND occurredAt >= json_each.value ->> 'from' AND occurredAt < json_each.value ->> 'before'`,
              // The windows drive the join, so each one is a search of the index.
              `json_each(?2) CROSS JOIN ${transaction.name}`,
            ),
          );
        if (payeeKeys.length) arms.push(arm("payee", payee, listed("key", payeeKeys)));
        const found = tagged(
          arms.length
            ? await batch(
                compounds(
                  ownerId,
                  // `?2` is the windows. Its arm binds it before any other arm binds.
                  windows.length
                    ? [
                        (bind) => (bind(JSON.stringify(windows)), arms[0]!(bind)),
                        ...arms.slice(1),
                      ]
                    : arms,
                ),
              )
            : [],
        );
        return {
          rows: rowsOf(found, "row", "transaction"),
          payees: rowsOf(found, "payee", "payee"),
        };
      }),
  };
}
