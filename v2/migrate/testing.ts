// Test support: invented V1 rows, and a V1 D1 beside a V2 D1 in one workerd.
import type { D1Database } from "@cloudflare/workers-types";
import { Miniflare } from "miniflare";
import { readdirSync, readFileSync } from "node:fs";
import { unstable_splitSqlQuery } from "wrangler";
import { payeeKey } from "../../domain/payee";
import { applyMigrations, clearTables } from "../store/d1/harness.ts";
import { decodeDump, emptyTables, type RawRow, type RawTables, type TableName } from "./v1.ts";
import { ownerRows, planOwner } from "./plan.ts";

export const ALICE = "owner-alice";
export const BOB = "owner-bob";
export const ASOF = Date.parse("2026-12-01T12:00:00+07:00");

export const wib = (local: string) => Date.parse(`${local}+07:00`);
const noon = wib("2026-06-10T12:00:00");

export type World = { [Name in TableName]?: ReadonlyArray<RawRow> };

export function tx(over: RawRow = {}): RawRow {
  const counterparty = (over["counterparty"] as string | undefined) ?? "Warung Rekaan";
  const direction = over["direction"] ?? "debit";
  const parserId = over["parserId"] ?? "bca";
  const receivedMoney = over["receivedMoney"] ?? 0;
  return {
    userId: ALICE,
    _id: "t1",
    _creationTime: 1.25,
    emailId: over["sourceId"] ? null : "e1",
    sourceId: null,
    amountMinor: 2_500_000,
    currency: "IDR",
    direction,
    counterparty,
    payeeKey: payeeKey(counterparty),
    occurredAt: noon,
    parserId,
    reference: null,
    bankTransfer: 0,
    receivedMoney,
    incoming: receivedMoney === 1 || (parserId === "bca-cash" && direction === "credit") ? 1 : 0,
    deletedAt: null,
    deletedBy: null,
    deletedConsentId: null,
    ...over,
  };
}

export function email(over: RawRow = {}): RawRow {
  const id = (over["_id"] as string | undefined) ?? "e1";
  return {
    userId: ALICE,
    _id: id,
    _creationTime: 1.25,
    gmailMessageId: `message-${id}`,
    mailbox: "kotak@contoh.test",
    from: "kabar@bank.contoh.test",
    subject: "Bukti transaksi",
    receivedAt: noon,
    parse: JSON.stringify({ status: "unrecognized" }),
    ...over,
  };
}

export const parsedTo = (transactionId: string) =>
  JSON.stringify({ status: "parsed", transactionId });

/** A parsed email and the Transaction it made. */
export function payment(id: string, over: RawRow = {}): World {
  const userId = (over["userId"] as string | undefined) ?? ALICE;
  return {
    inboundEmails: [email({ userId, _id: `e-${id}`, parse: parsedTo(id) })],
    transactions: [tx({ _id: id, emailId: `e-${id}`, ...over })],
  };
}

export const draft = (over: RawRow = {}) =>
  JSON.stringify({
    amountMinor: 1_000_000,
    currency: "IDR",
    direction: "debit",
    counterparty: "Toko Khayalan",
    occurredDate: "2026-06-11",
    occurredTime: null,
    occurredAt: wib("2026-06-11T12:00:00"),
    suggestedGroupId: null,
    suggestionSource: null,
    paymentMethod: null,
    notes: null,
    confidence: null,
    reference: null,
    ...over,
  });

export function ingestion(over: RawRow = {}): RawRow {
  return {
    userId: ALICE,
    id: "i1",
    kind: "manual",
    status: "draft",
    consentId: null,
    grantGeneration: null,
    r2Key: null,
    extraction: draft(),
    transactionId: null,
    createdAt: ASOF - 1_000,
    updatedAt: ASOF - 1_000,
    expiresAt: ASOF + 3_600_000,
    ...over,
  };
}

export const payee = (name: string, group: string, userId = ALICE): RawRow => ({
  userId,
  name,
  group,
  ownerConfirmed: 1,
});

export const guess = (name: string, over: RawRow): RawRow => ({
  userId: ALICE,
  name,
  group: null,
  suggestion: null,
  confidence: 0.5,
  model: "model-contoh",
  createdAt: 1,
  ...over,
});

export const grabReceipt = (over: RawRow): RawRow => ({
  userId: ALICE,
  _id: "g1",
  emailId: "e-g1",
  bookingCode: "A-REKAAN1",
  kind: "ride",
  amountMinor: 1_800_000,
  currency: "IDR",
  from: "Gerbang Utara",
  to: "Rumah Dongeng",
  ...over,
});

export const rules = (revision: number, alertIdr: number, over: RawRow = {}): RawRow => ({
  userId: ALICE,
  revision,
  rules: JSON.stringify({
    usualPercent: 3,
    usualIdr: 1000,
    abovePercent: 10,
    aboveIdr: 50_000,
    alertPercent: 50,
    alertIdr,
  }),
  consentId: null,
  createdAt: wib("2026-07-01T00:00:00") + revision,
  action: "set",
  ...over,
});

export const batch = (
  id: string,
  appliedVersion: number,
  changes: ReadonlyArray<{ payeeKey: string; from: string | null; to: string | null }>,
  over: RawRow = {},
): RawRow => ({
  userId: ALICE,
  id,
  consentId: null,
  grantGeneration: null,
  expectedVersion: appliedVersion - 1,
  changes: JSON.stringify(changes),
  status: "applied",
  createdAt: wib("2026-08-01T00:00:00") + appliedVersion,
  expiresAt: wib("2026-08-02T00:00:00"),
  appliedVersion,
  confirmedBefore: "[]",
  confirmedAfter: "[]",
  ...over,
});

export const grant = (consentId = "consent-1", userId = ALICE, over: RawRow = {}): RawRow => ({
  userId,
  consentId,
  clientId: "client-contoh",
  access: "write",
  generation: 0,
  createdAt: 1,
  allowRules: 1,
  ...over,
});

export const gmailConnection = (userId = ALICE, over: RawRow = {}): RawRow => ({
  userId,
  id: `connection-${userId}`,
  emailAddress: "kotak@contoh.test",
  sources: '["bca"]',
  days: 30,
  consentFrom: 1,
  tokens: "sealed-token-contoh",
  syncedThrough: 2,
  lastImportedAt: 3,
  lastError: null,
  runId: null,
  runFrom: null,
  runThrough: null,
  pageToken: null,
  leaseToken: null,
  leaseUntil: 0,
  ...over,
});

export function merge(...worlds: ReadonlyArray<World>): World {
  const merged = emptyTables();
  for (const world of worlds)
    for (const [name, rows] of Object.entries(world)) merged[name as TableName].push(...rows!);
  return merged;
}

export const rawDump = (world: World, hasTokens = false) => ({
  format: 1 as const,
  asOf: ASOF,
  hasTokens,
  tables: { ...emptyTables(), ...world } as RawTables,
});

export const dumpOf = (world: World, hasTokens = false) => decodeDump(rawDump(world, hasTokens));

export const planFor = (world: World, owner = ALICE, hasTokens = false) =>
  planOwner(ownerRows(dumpOf(world, hasTokens), owner));

const v1Migrations = new URL("../../migrations/", import.meta.url);

/** Parents before children, so V1's foreign keys hold while seeding. */
const seedOrder: ReadonlyArray<TableName> = [
  "mcpGrants",
  "inboundEmails",
  "ingestionSources",
  "transactions",
  "grabReceipts",
  "payees",
  "payeeAiGroups",
  "repeatingPaymentEnds",
  "ownerSpendingRules",
  "groupChangeBatches",
  "gmailConnections",
  "ownerAnalytics",
];

export async function openWorlds() {
  const miniflare = new Miniflare({
    modules: true,
    script: "export default { fetch: () => new Response() }",
    d1Databases: ["V1", "V2"],
  });
  const v1 = (await miniflare.getD1Database("V1")) as unknown as D1Database;
  const v2 = (await miniflare.getD1Database("V2")) as unknown as D1Database;
  for (const file of readdirSync(v1Migrations).sort()) {
    const sql = readFileSync(new URL(file, v1Migrations), "utf8");
    await v1.batch(unstable_splitSqlQuery(sql).map((statement) => v1.prepare(statement)));
  }
  await applyMigrations(v2);

  /** Writes invented rows into V1. Its triggers keep the daily totals. */
  const seed = async (world: World) => {
    const statements = seedOrder.flatMap((table) => {
      const rows = world[table] ?? [];
      if (!rows.length) return [];
      const columns = Object.keys(rows[0]!).filter((column) => column !== "incoming");
      return v1
        .prepare(
          `INSERT INTO ${table} (${columns.map((column) => `"${column}"`).join(", ")})
           SELECT ${columns.map((column) => `value ->> '$."${column}"'`).join(", ")}
           FROM json_each(?1)`,
        )
        .bind(JSON.stringify(rows));
    });
    if (statements.length) await v1.batch(statements);
  };

  const clearV1 = async () => {
    const emptied = [...seedOrder].reverse() as string[];
    await v1.batch(
      [...emptied, "ownerDailySpending", "ownerHomeState", "ownerGroupVersions"].map((table) =>
        v1.prepare(`DELETE FROM ${table}`),
      ),
    );
  };

  return {
    v1,
    v2,
    seed,
    clearV1,
    clearV2: () => clearTables(v2),
    dispose: () => miniflare.dispose(),
  };
}

export type Worlds = Awaited<ReturnType<typeof openWorlds>>;
