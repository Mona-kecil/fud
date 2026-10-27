import type { D1Database } from "@cloudflare/workers-types";
import { aiGrant, groupBatch, groupChanges, type GroupChange } from "../domain/ai";
import { payeeKey } from "../domain/payee";
import { HttpError } from "./errors";
import type { McpOwner } from "./mcp-auth";

export class GroupChanges {
  constructor(
    private readonly db: D1Database,
    private readonly userId: string,
  ) {}

  async version() {
    const row = await this.db
      .prepare("SELECT version FROM ownerGroupVersions WHERE userId = ?")
      .bind(this.userId)
      .first<{ version: number }>();
    return row?.version ?? 0;
  }

  async grant(caller: McpOwner) {
    await this.db
      .prepare(
        "INSERT INTO mcpGrants (userId, consentId, clientId, access, createdAt) VALUES (?, ?, ?, 'read', ?) ON CONFLICT DO NOTHING",
      )
      .bind(this.userId, caller.consentId, caller.clientId, Date.now())
      .run();
    const row = aiGrant.parse(
      await this.db
        .prepare(
          "SELECT consentId, clientId, access, generation, createdAt FROM mcpGrants WHERE userId = ? AND consentId = ?",
        )
        .bind(this.userId, caller.consentId)
        .first(),
    );
    if (row.clientId !== caller.clientId || row.access === "revoked")
      throw new HttpError(
        403,
        "This AI connection has been disconnected. Enable it in Fud Settings.",
      );
    return row;
  }

  async setAccess(consentId: string, access: "read" | "write" | "revoked") {
    const result = await this.db
      .prepare(
        "UPDATE mcpGrants SET access = ?, generation = generation + 1 WHERE userId = ? AND consentId = ?",
      )
      .bind(access, this.userId, consentId)
      .run();
    if (!result.meta.changes) throw new HttpError(404, "AI connection not found.");
  }

  async settings() {
    const [grants, batches] = await Promise.all([
      this.db
        .prepare(
          "SELECT consentId, clientId, access, generation, createdAt FROM mcpGrants WHERE userId = ? ORDER BY createdAt DESC LIMIT 100",
        )
        .bind(this.userId)
        .all(),
      this.db
        .prepare(
          "SELECT * FROM groupChangeBatches WHERE userId = ? AND status = 'applied' ORDER BY createdAt DESC, id DESC LIMIT 50",
        )
        .bind(this.userId)
        .all<{ changes: string }>(),
    ]);
    return {
      grants: grants.results.map((row) => aiGrant.parse(row)),
      batches: batches.results.map((row) =>
        groupBatch.parse({ ...row, changes: JSON.parse(row.changes) }),
      ),
    };
  }

  async batch(id: string, caller?: McpOwner) {
    const row = await this.db
      .prepare(
        "SELECT * FROM groupChangeBatches WHERE userId = ? AND id = ? AND (? IS NULL OR consentId = ?)",
      )
      .bind(this.userId, id, caller?.consentId ?? null, caller?.consentId ?? null)
      .first<{ changes: string; grantGeneration: number | null }>();
    if (!row) throw new HttpError(404, "Category change not found.");
    return {
      ...groupBatch.parse({ ...row, changes: JSON.parse(row.changes) }),
      grantGeneration: row.grantGeneration,
    };
  }

  async prepare(expectedVersion: number, input: GroupChange[], caller?: McpOwner) {
    const changes = groupChanges
      .parse(input)
      .map((change) => ({ ...change, payeeKey: payeeKey(change.payeeKey) }));
    if (new Set(changes.map(({ payeeKey }) => payeeKey)).size !== changes.length)
      throw new HttpError(400, "Choose each Payee once.");
    if (caller && changes.some(({ from, to }) => from === "own" || to === "own"))
      throw new HttpError(403, "Change My accounts in Fud.");
    if (changes.every(({ from, to }) => from === to))
      throw new HttpError(400, "No categories would change.");
    const grant = caller ? await this.grant(caller) : null;
    if (grant && grant.access !== "write")
      throw new HttpError(403, "Enable Change categories in Fud Settings first.");
    if ((await this.version()) !== expectedVersion)
      throw new HttpError(
        409,
        "Categories changed. Read the Payees again before preparing this batch.",
      );
    const { results } = await this.db
      .prepare(
        `SELECT t.payeeKey, p."group", COUNT(*) AS transactions FROM transactions t
       LEFT JOIN payees p ON p.userId = t.userId AND p.name = t.payeeKey
       WHERE t.userId = ? AND t.payeeKey IN (SELECT json_extract(value, '$.payeeKey') FROM json_each(?))
       GROUP BY t.payeeKey`,
      )
      .bind(this.userId, JSON.stringify(changes))
      .all<{ payeeKey: string; group: GroupChange["from"]; transactions: number }>();
    for (const change of changes) {
      const row = results.find(({ payeeKey }) => payeeKey === change.payeeKey);
      if (!row) throw new HttpError(400, "Choose an existing Payee from your record.");
      if (row.group !== change.from)
        throw new HttpError(409, "A category changed. Read the Payees again.");
    }
    const now = Date.now();
    const id = crypto.randomUUID();
    await this.db
      .prepare(
        "DELETE FROM groupChangeBatches WHERE userId = ? AND status = 'pending' AND expiresAt <= ?",
      )
      .bind(this.userId, now)
      .run();
    await this.db
      .prepare(
        "INSERT INTO groupChangeBatches (userId, id, consentId, grantGeneration, expectedVersion, changes, status, createdAt, expiresAt) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?, ?)",
      )
      .bind(
        this.userId,
        id,
        caller?.consentId ?? null,
        grant?.generation ?? null,
        expectedVersion,
        JSON.stringify(changes),
        now,
        now + 900_000,
      )
      .run();
    return {
      ...(await this.batch(id, caller)),
      scope: "all_history_and_future",
      affectedTransactions: results.reduce((sum, row) => sum + row.transactions, 0),
    };
  }

  async apply(id: string, caller?: McpOwner) {
    if (caller) {
      const grant = await this.grant(caller);
      if (grant.access !== "write")
        throw new HttpError(403, "Enable Change categories in Fud Settings first.");
    }
    const batch = await this.batch(id, caller);
    if (batch.status === "applied") return batch;
    // The claim and every write share one transaction; an unclaimed batch writes nothing.
    const claimed =
      "EXISTS (SELECT 1 FROM groupChangeBatches WHERE userId = ? AND id = ? AND status = 'applying')";
    await this.db.batch([
      this.db
        .prepare(
          "INSERT INTO ownerGroupVersions (userId, version) VALUES (?, 0) ON CONFLICT DO NOTHING",
        )
        .bind(this.userId),
      this.db
        .prepare(
          `UPDATE groupChangeBatches SET status = 'applying'
        WHERE userId = ? AND id = ? AND status = 'pending' AND expiresAt > ?
        AND expectedVersion = (SELECT version FROM ownerGroupVersions WHERE userId = ?)
        AND (consentId IS NULL OR EXISTS (SELECT 1 FROM mcpGrants g WHERE g.userId = groupChangeBatches.userId
          AND g.consentId = groupChangeBatches.consentId AND g.access = 'write' AND g.generation = groupChangeBatches.grantGeneration))`,
        )
        .bind(this.userId, id, Date.now(), this.userId),
      this.db
        .prepare(
          `DELETE FROM payees WHERE userId = ? AND ${claimed}
        AND name IN (SELECT json_extract(value, '$.payeeKey') FROM json_each(?) WHERE json_extract(value, '$.to') IS NULL)`,
        )
        .bind(this.userId, this.userId, id, JSON.stringify(batch.changes)),
      this.db
        .prepare(
          `INSERT INTO payees (userId, name, "group")
        SELECT ?, json_extract(value, '$.payeeKey'), json_extract(value, '$.to') FROM json_each(?)
        WHERE json_extract(value, '$.to') IS NOT NULL AND ${claimed}
        ON CONFLICT (userId, name) DO UPDATE SET "group" = excluded."group"`,
        )
        .bind(this.userId, JSON.stringify(batch.changes), this.userId, id),
      this.db
        .prepare(
          `UPDATE ownerGroupVersions SET version = version + 1 WHERE userId = ? AND ${claimed}`,
        )
        .bind(this.userId, this.userId, id),
      this.db
        .prepare(
          "UPDATE groupChangeBatches SET status = 'applied', appliedVersion = (SELECT version FROM ownerGroupVersions WHERE userId = ?) WHERE userId = ? AND id = ? AND status = 'applying'",
        )
        .bind(this.userId, this.userId, id),
    ]);
    const result = await this.batch(id, caller);
    if (result.status !== "applied")
      throw new HttpError(
        409,
        "Batch expired, access changed, or categories changed. Prepare a new batch.",
      );
    return result;
  }

  async undo(id: string, caller?: McpOwner) {
    const batch = await this.batch(id, caller);
    if (batch.status !== "applied" || batch.appliedVersion === null)
      throw new HttpError(409, "Only a saved category change can be undone.");
    const inverse = await this.prepare(
      batch.appliedVersion,
      batch.changes.map(({ payeeKey, from, to }) => ({ payeeKey, from: to, to: from })),
      caller,
    );
    return this.apply(inverse.id, caller);
  }
}
