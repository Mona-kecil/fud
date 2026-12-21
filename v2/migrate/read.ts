// V1 rows from a D1 binding or from the Cloudflare D1 HTTP API. Both send SELECT and nothing else.
import type { D1Database } from "@cloudflare/workers-types";
import { MigrationError } from "./errors.ts";
import {
  emptyTables,
  primaryKeys,
  rowSchemas,
  tableNames,
  type RawDump,
  type RawRow,
  type TableName,
} from "./v1.ts";

export type Statement = { readonly sql: string; readonly params?: ReadonlyArray<string> };

/** One round trip. The statements run as one D1 batch. */
export type Query = (statements: ReadonlyArray<Statement>) => Promise<RawRow[][]>;

function selectOnly(statements: ReadonlyArray<Statement>) {
  // A second statement needs a semicolon, so none may appear anywhere.
  for (const { sql } of statements)
    if (!/^SELECT\s/.test(sql) || sql.includes(";"))
      throw new MigrationError("v1.sql.notSelect", "query", sql);
}

export const bindingQuery =
  (db: D1Database): Query =>
  async (statements) => {
    selectOnly(statements);
    const results = await db.batch<RawRow>(
      statements.map(({ sql, params = [] }) => db.prepare(sql).bind(...params)),
    );
    return results.map((result) => result.results);
  };

type ApiResponse = {
  readonly success: boolean;
  readonly errors?: ReadonlyArray<{ code: number }>;
  readonly result?: ReadonlyArray<{ success?: boolean; results?: RawRow[] }> | null;
};

export function httpQuery(options: {
  readonly accountId: string;
  readonly databaseId: string;
  readonly token: string;
  readonly fetch?: typeof globalThis.fetch;
}): Query {
  const { accountId, databaseId, token, fetch = globalThis.fetch } = options;
  const url = `https://api.cloudflare.com/client/v4/accounts/${accountId}/d1/database/${databaseId}/query`;
  return async (statements) => {
    selectOnly(statements);
    const response = await fetch(url, {
      method: "POST",
      headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
      body: JSON.stringify({ batch: statements.map(({ sql, params = [] }) => ({ sql, params })) }),
    });
    const body = (await response.json().catch(() => null)) as ApiResponse | null;
    const results = body?.result;
    if (
      !response.ok ||
      !body?.success ||
      results?.length !== statements.length ||
      !results.every((result) => result.success && result.results)
    )
      // Messages can quote values, so only the status and code go on.
      throw new MigrationError("v1.http", `${response.status}/${body?.errors?.[0]?.code ?? "?"}`);
    return results.map((result) => result.results!);
  };
}

/** Tables V1 has that V2 drops or that hold derived numbers. See "Data migration". */
const dropped = new Set([
  "ownerPreferences",
  "gmailStates",
  "mediaUploads",
  "pushSubscriptions",
  "monthAlerts",
  "ownerHomeState",
  "homeChecks",
  "ownerGroupVersions",
]);

const columnsOf = (table: TableName, tokens: boolean) => {
  // Only this table holds a secret, so only it names its columns.
  if (table !== "gmailConnections") return "*";
  return Object.keys(rowSchemas.gmailConnections.fields)
    .filter((column) => tokens || column !== "tokens")
    .map((column) => `"${column}"`)
    .join(", ");
};

function page(table: TableName, tokens: boolean, size: number, after: RawRow | null): Statement {
  const key = primaryKeys[table];
  const names = key.map((column) => `"${column}"`).join(", ");
  const where = after ? `WHERE (${names}) > (${key.map((_, n) => `?${n + 1}`).join(", ")})` : "";
  return {
    sql: `SELECT ${columnsOf(table, tokens)} FROM ${table} ${where} ORDER BY ${names} LIMIT ${size}`,
    params: after ? key.map((column) => String(after[column])) : [],
  };
}

// V1 bumps ownerHomeState.revision on every write to the record; the rest cover what it misses.
const fingerprint: ReadonlyArray<Statement> = [
  { sql: "SELECT userId, revision FROM ownerHomeState ORDER BY userId" },
  {
    sql: `SELECT ${tableNames.map((name) => `(SELECT count(*) FROM ${name}) AS ${name}`).join(", ")},
      (SELECT total(updatedAt) FROM ingestionSources) AS edits,
      (SELECT total(generation) FROM mcpGrants) AS grants,
      (SELECT total(createdAt) FROM payeeAiGroups) AS guesses,
      (SELECT total(lastPaidAt) FROM repeatingPaymentEnds) AS ends`,
  },
];

export async function readRaw(
  query: Query,
  options: { tokens: boolean; asOf: number; pageSize?: number },
): Promise<RawDump> {
  const { tokens, asOf, pageSize = 500 } = options;
  const [present, ...before] = await query([
    { sql: "SELECT name FROM sqlite_schema WHERE type = 'table' ORDER BY name" },
    ...fingerprint,
  ]);
  const known = new Set<string>([...tableNames, ...dropped]);
  for (const { name } of present!)
    if (!/^(sqlite_|_cf_|d1_)/.test(name as string) && !known.has(name as string))
      throw new MigrationError("v1.table.unknown", name as string);

  // Each round asks for the next page of every unfinished table in one request.
  const tables = emptyTables();
  let pending: TableName[] = [...tableNames];
  while (pending.length) {
    const results = await query(
      pending.map((name) => page(name, tokens, pageSize, tables[name].at(-1) ?? null)),
    );
    pending = pending.filter((name, index) => {
      tables[name].push(...results[index]!);
      return results[index]!.length === pageSize;
    });
  }

  if (JSON.stringify(await query(fingerprint)) !== JSON.stringify(before))
    throw new MigrationError("v1.changed", "read", "V1 changed during the read. Run it again.");
  return { format: 1, asOf, hasTokens: tokens, tables };
}
