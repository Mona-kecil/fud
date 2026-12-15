import type { D1Database } from "@cloudflare/workers-types";
import { defaultPolicy, spendingPolicy, type SpendingPolicy } from "../domain/spendingPolicy";
import type { McpOwner } from "./mcp-auth";
import { HttpError } from "./errors";

type Revision = {
  revision: number;
  rules: string;
  consentId: string | null;
  createdAt: number;
  action: "set" | "reset" | "undo";
};

function policy(row?: Pick<Revision, "revision" | "rules"> | null) {
  return row
    ? { revision: row.revision, rules: spendingPolicy.parse(JSON.parse(row.rules)) }
    : { revision: 0, rules: defaultPolicy };
}

export async function readPolicy(db: D1Database, userId: string) {
  return policy(
    await db
      .prepare(
        "SELECT revision, rules FROM ownerSpendingRules WHERE userId = ? ORDER BY revision DESC LIMIT 1",
      )
      .bind(userId)
      .first<Pick<Revision, "revision" | "rules">>(),
  );
}

export async function policySettings(db: D1Database, userId: string) {
  const { results } = await db
    .prepare(
      "SELECT revision, rules, consentId, createdAt, action FROM ownerSpendingRules WHERE userId = ? ORDER BY revision DESC LIMIT 51",
    )
    .bind(userId)
    .all<Revision>();
  const rows = results.map((row) => ({ ...row, ...policy(row) }));
  return {
    policy: policy(results[0]),
    policyHistory: rows
      .slice(0, 50)
      .map((row, i) => ({ ...row, previous: rows[i + 1]?.rules ?? defaultPolicy })),
  };
}

export async function updatePolicy(
  db: D1Database,
  caller: McpOwner,
  generation: number,
  expectedRevision: number,
  input: SpendingPolicy | null,
) {
  const rules = spendingPolicy.parse(input ?? defaultPolicy);
  const revision = expectedRevision + 1;
  const result = await db
    .prepare(
      `INSERT INTO ownerSpendingRules(userId, revision, rules, consentId, createdAt, action)
    SELECT ?1, ?2, ?3, ?4, ?5, ?6 WHERE (SELECT COALESCE(MAX(revision),0) FROM ownerSpendingRules WHERE userId = ?1) = ?7
      AND EXISTS (SELECT 1 FROM mcpGrants WHERE userId = ?1 AND consentId = ?4 AND clientId = ?8
        AND access <> 'revoked' AND allowRules = 1 AND generation = ?9)`,
    )
    .bind(
      caller.userId,
      revision,
      JSON.stringify(rules),
      caller.consentId,
      Date.now(),
      input ? "set" : "reset",
      expectedRevision,
      caller.clientId,
      generation,
    )
    .run();
  if (!result.meta.changes)
    throw new HttpError(409, "Rules or permission changed. Read spending rules again.");
  return { revision, rules };
}

export async function restorePolicy(
  db: D1Database,
  userId: string,
  expectedRevision: number,
  action: "reset" | "undo",
) {
  // Restore from the same Owner's history inside the revision check. Revision zero is implicit.
  const result = await db
    .prepare(
      `INSERT INTO ownerSpendingRules(userId, revision, rules, consentId, createdAt, action)
    SELECT ?1, ?2 + 1, CASE WHEN ?3 = 'reset' OR ?2 = 1 THEN ?4 ELSE
      (SELECT rules FROM ownerSpendingRules WHERE userId = ?1 AND revision = ?2 - 1) END, NULL, ?5, ?3
    WHERE (SELECT MAX(revision) FROM ownerSpendingRules WHERE userId = ?1) = ?2`,
    )
    .bind(userId, expectedRevision, action, JSON.stringify(defaultPolicy), Date.now())
    .run();
  if (!result.meta.changes) throw new HttpError(409, "Rules changed. Read spending rules again.");
  return { saved: true };
}
