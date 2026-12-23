// Writes plans into a V2 D1. This is the one writer that goes around `commit`.
//
// Each Owner is one D1 batch, so a run that dies leaves every Owner either as before or as
// planned. `migratedOwners.head` marks the last change the migration wrote. Any change above
// it came through `commit`, and the batch then writes nothing for that Owner.
import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import { keyOf } from "../core/commit.ts";
import type { Entity } from "../core/model.ts";
import { tables } from "../store/d1/adapter.ts";
import type { OwnerPlan } from "./plan.ts";

/** Every table that holds an Owner's rows, children before parents. */
const owned = [
  "changeEntries",
  "changes",
  "sources",
  "transactions",
  "categories",
  "accounts",
  "payees",
  "balances",
  "dismissals",
  "taxYears",
  "settings",
  "mcpGrants",
  "ownerAnalytics",
  "migratedOwners",
];

/**
 * Whether V2 has written for this Owner: a change past the migration's own, a mailbox it ran
 * or connected, or the migration's mailbox gone.
 */
const changedSince = `(EXISTS (SELECT 1 FROM changes WHERE ownerId = ?1
    AND seq > COALESCE((SELECT head FROM migratedOwners WHERE ownerId = ?1), 0))
  OR EXISTS (SELECT 1 FROM gmailConnections WHERE ownerId = ?1 AND migrated = 0)
  OR EXISTS (SELECT 1 FROM migratedOwners AS wrote WHERE wrote.ownerId = ?1
    AND wrote.connectionId IS NOT NULL AND NOT EXISTS (SELECT 1 FROM gmailConnections
      WHERE ownerId = ?1 AND id = wrote.connectionId)))`;

type Column = { readonly name: string; readonly path: string };

const plain = (...names: ReadonlyArray<string>): Column[] =>
  names.map((name) => ({ name, path: name }));

const extra = {
  changes: plain("seq", "actor", "at", "undoes"),
  changeEntries: plain("seq", "n", "entity", "key", "before", "after"),
  gmailConnections: plain(
    "id",
    "emailAddress",
    "days",
    "consentFrom",
    "tokens",
    "syncedThrough",
    "lastImportedAt",
    "lastError",
    "runId",
    "runFrom",
    "runThrough",
    "pageToken",
    "leaseToken",
    "leaseUntil",
    "readSenders",
    "lookedBackAt",
    "migrated",
  ),
  mcpGrants: plain("consentId", "clientId", "access", "generation", "createdAt", "allowRules"),
  ownerAnalytics: plain("enabled"),
};

/** JSON arrays of rows, each small enough for one D1 value. */
function chunks(rows: ReadonlyArray<unknown>, maxBytes: number): string[] {
  const made: string[] = [];
  let part: string[] = [];
  let size = 0;
  for (const row of rows) {
    const text = JSON.stringify(row);
    const bytes = Buffer.byteLength(text) + 1;
    if (part.length && size + bytes > maxBytes) {
      made.push(`[${part.join(",")}]`);
      part = [];
      size = 0;
    }
    part.push(text);
    size += bytes;
  }
  if (part.length) made.push(`[${part.join(",")}]`);
  return made;
}

function statementsFor(
  db: D1Database,
  ownerId: string,
  plan: OwnerPlan | null,
  chunkBytes: number,
): D1PreparedStatement[] {
  const bind = (sql: string, ...rest: ReadonlyArray<unknown>) =>
    db.prepare(sql).bind(ownerId, ...rest);
  const insert = (table: string, columns: ReadonlyArray<Column>, rows: ReadonlyArray<unknown>) =>
    chunks(rows, chunkBytes).map((chunk) =>
      bind(
        `INSERT INTO ${table} (ownerId, ${columns.map(({ name }) => `"${name}"`).join(", ")})
         SELECT ?1, ${columns.map(({ path }) => `value ->> '$.${path}'`).join(", ")}
         FROM json_each(?2)`,
        chunk,
      ),
    );
  const entity = (name: Entity, rows: ReadonlyArray<object>) =>
    insert(
      tables[name].name,
      tables[name].columns.map((column) => ({ name: column.name, path: column.path.join(".") })),
      rows,
    );

  // A foreign change must abort the batch, and only a broken foreign key can do that here.
  const guard = bind(
    `INSERT INTO changeEntries (ownerId, seq, n, entity, "key", "before", "after")
     SELECT ?1, 0, 0, 'guard', '[]', NULL, '{}' WHERE ${changedSince}`,
  );
  const replaceGmail = plan === null || plan.gmailConnections !== null;
  const deletes = [...owned, ...(replaceGmail ? ["gmailConnections"] : [])].map((table) =>
    bind(`DELETE FROM ${table} WHERE ownerId = ?1`),
  );
  if (plan === null) return [guard, ...deletes];

  const changes = plan.changes.map(({ id, actor, at, undoes }) => ({
    seq: id,
    actor: JSON.stringify(actor),
    at,
    undoes,
  }));
  const entries = plan.changes.flatMap((change) =>
    change.entries.map((entry, n) => ({
      seq: change.id,
      n,
      entity: entry.entity,
      key: JSON.stringify(keyOf(entry.entity, entry.after)),
      before: entry.before,
      after: entry.after,
    })),
  );
  return [
    guard,
    ...deletes,
    ...insert("changes", extra.changes, changes),
    ...insert("changeEntries", extra.changeEntries, entries),
    ...entity("source", plan.sources),
    ...entity("transaction", plan.transactions),
    ...entity("category", plan.categories),
    ...entity("payee", plan.payees),
    ...entity("dismissal", plan.dismissals),
    ...entity("settings", plan.settings ? [plan.settings] : []),
    ...insert("gmailConnections", extra.gmailConnections, plan.gmailConnections ?? []),
    ...insert("mcpGrants", extra.mcpGrants, plan.mcpGrants),
    ...insert("ownerAnalytics", extra.ownerAnalytics, plan.ownerAnalytics),
    bind(
      `INSERT INTO migratedOwners (ownerId, head, connectionId)
       VALUES (?1, ?2, (SELECT id FROM gmailConnections WHERE ownerId = ?1 AND migrated = 1))`,
      plan.changes.length,
    ),
  ];
}

export async function writePlans(
  db: D1Database,
  plans: ReadonlyArray<OwnerPlan>,
  options: { chunkBytes?: number } = {},
): Promise<{ written: number; refused: string[] }> {
  const { chunkBytes = 1_000_000 } = options;
  const { results } = await db
    .prepare("SELECT ownerId FROM migratedOwners")
    .all<{ ownerId: string }>();
  const planned = new Map<string, OwnerPlan | null>(results.map(({ ownerId }) => [ownerId, null]));
  for (const plan of plans) planned.set(plan.ownerId, plan);

  let written = 0;
  const refused: string[] = [];
  for (const [ownerId, plan] of planned) {
    try {
      await db.batch(statementsFor(db, ownerId, plan, chunkBytes));
      if (plan) written++;
    } catch (error) {
      const changed = await db.prepare(`SELECT ${changedSince} AS changed`).bind(ownerId).first();
      if (!changed?.["changed"]) throw error;
      refused.push(ownerId);
    }
  }
  return { written, refused };
}

/** Every row of every V2 table, in a fixed order, to show that a run changed nothing. */
export async function snapshot(db: D1Database): Promise<Record<string, string[]>> {
  const { results } = await db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND sql LIKE '%STRICT%' ORDER BY name")
    .all<{ name: string }>();
  const read = await db.batch(results.map(({ name }) => db.prepare(`SELECT * FROM ${name}`)));
  return Object.fromEntries(
    results.map(({ name }, index) => [
      name,
      read[index]!.results.map((row) => JSON.stringify(row)).sort(),
    ]),
  );
}
