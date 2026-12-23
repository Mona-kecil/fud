import type { D1Database } from "@cloudflare/workers-types";
import { Miniflare } from "miniflare";
import { readdirSync, readFileSync } from "node:fs";
import { unstable_splitSqlQuery } from "wrangler";
import type { MailHarness } from "../testing.ts";
import { makeD1 } from "./adapter.ts";
import { makeD1Mailboxes } from "./mailboxes.ts";
import { makeD1Rates } from "./rates.ts";

const migrations = new URL("migrations/", import.meta.url);

/** Applies every V2 migration to an empty D1. */
export async function applyMigrations(db: D1Database) {
  const sql = readdirSync(migrations)
    .sort()
    .map((file) => readFileSync(new URL(file, migrations), "utf8"))
    .join("\n");
  // Wrangler's own split, which keeps a trigger whole.
  await db.batch(unstable_splitSqlQuery(sql).map((statement) => db.prepare(statement)));
}

export async function clearTables(db: D1Database) {
  const { results } = await db
    .prepare("SELECT name FROM sqlite_schema WHERE type = 'table' AND sql LIKE '%STRICT%'")
    .all<{ name: string }>();
  // Entries go first, since they point at changes.
  const names = results.map(({ name }) => name);
  names.sort((a) => (a === "changeEntries" ? -1 : 1));
  await db.batch(names.map((name) => db.prepare(`DELETE FROM ${name}`)));
}

/** A real D1 in workerd, with every migration applied. */
export async function openD1() {
  const miniflare = new Miniflare({
    modules: true,
    script: "export default { fetch: () => new Response() }",
    d1Databases: ["DB"],
  });
  const db = (await miniflare.getD1Database("DB")) as unknown as D1Database;
  await applyMigrations(db);

  const harness: MailHarness = {
    adapter: makeD1(db),
    rates: makeD1Rates(db),
    mailboxes: makeD1Mailboxes(db),
    connectMailbox: async (owner, connection) => {
      await db
        .prepare(
          `INSERT INTO gmailConnections
             (ownerId, id, emailAddress, days, consentFrom, tokens, syncedThrough, lastImportedAt,
              readSenders, lookedBackAt)
           VALUES (?1, ?2, ?3, 30, ?4, ?5, ?6, ?7, ?8, ?9)
           ON CONFLICT (ownerId) DO UPDATE SET id = excluded.id, emailAddress = excluded.emailAddress,
             consentFrom = excluded.consentFrom, tokens = excluded.tokens,
             syncedThrough = excluded.syncedThrough, lastImportedAt = excluded.lastImportedAt,
             readSenders = excluded.readSenders, lookedBackAt = excluded.lookedBackAt,
             lastError = NULL, runId = NULL, runFrom = NULL, runThrough = NULL, runSenders = NULL,
             pageToken = NULL, pass = 0, found = 0, currentId = NULL, tries = 0, retryAt = 0,
             leaseToken = NULL, leaseUntil = 0, migrated = 0`,
        )
        .bind(
          owner,
          connection.connectionId,
          connection.emailAddress,
          connection.consentFrom,
          connection.tokens,
          connection.syncedThrough ?? connection.consentFrom,
          connection.lastImportedAt ?? null,
          JSON.stringify(connection.readSenders ?? []),
          connection.lookedBackAt ?? 0,
        )
        .run();
    },
    connectGmail: async (owner, id) => {
      await db
        .prepare(
          `INSERT INTO gmailConnections
             (ownerId, id, emailAddress, days, consentFrom, tokens, syncedThrough)
           VALUES (?1, ?2, 'me@example.test', 30, 0, 'sealed', 0)`,
        )
        .bind(owner, id)
        .run();
    },
    disconnectGmail: async (owner) => {
      await db.prepare("DELETE FROM gmailConnections WHERE ownerId = ?1").bind(owner).run();
    },
    grant: async (owner, consentId, access) => {
      await db
        .prepare(
          `INSERT INTO mcpGrants (ownerId, consentId, clientId, access, createdAt)
           VALUES (?1, ?2, 'client', ?3, 0)
           ON CONFLICT (ownerId, consentId) DO UPDATE SET access = excluded.access`,
        )
        .bind(owner, consentId, access)
        .run();
    },
    revoke: async (owner, consentId) => {
      await db
        .prepare("UPDATE mcpGrants SET access = 'revoked' WHERE ownerId = ?1 AND consentId = ?2")
        .bind(owner, consentId)
        .run();
    },
  };

  return {
    db,
    harness,
    clear: () => clearTables(db),
    dispose: () => miniflare.dispose(),
  };
}
