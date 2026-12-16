// @vitest-environment node
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { mediaSpec, parseCsvImport } from "../domain/ingestion";
import { payeeKey } from "../domain/payee";
import { applyMigrations, migrations } from "../scripts/local-schema.mjs";
import { checkHome } from "../worker/home-check";
import { GroupChanges } from "../worker/group-changes";
import { Ingestion, pruneStaleDrafts } from "../worker/ingestion";
import type { McpOwner } from "../worker/mcp-auth";
import { Ledger } from "../worker/ledger";

let runtime: Miniflare;
let db: Awaited<ReturnType<Miniflare["getD1Database"]>>;

beforeAll(async () => {
  runtime = new Miniflare({
    modules: true,
    script: "export default { fetch() { return new Response('ok'); } }",
    compatibilityDate: "2026-07-30",
    d1Databases: ["DB"],
  });
  db = await runtime.getD1Database("DB");
  const cut = migrations.indexOf("0015_multi_source.sql");
  await applyMigrations(db, migrations.slice(0, cut));
  await db.batch([
    db.prepare(
      `INSERT INTO inboundEmails (userId,_id,_creationTime,gmailMessageId,mailbox,"from",subject,receivedAt,parse)
       VALUES ('pre-migration','email-1',1,'gm-1','a@example.com','bca@bca.co.id','Receipt',1,'{"status":"parsed","transactionId":"tx-pre"}')`,
    ),
    db.prepare(
      `INSERT INTO transactions (userId,_id,_creationTime,emailId,amountMinor,currency,direction,counterparty,payeeKey,occurredAt,parserId,reference)
       VALUES ('pre-migration','tx-pre',1,'email-1',5000000,'IDR','debit','Kopi Kenangan','KOPI KENANGAN',1756702800000,'bca','ref-pre')`,
    ),
  ]);
  await applyMigrations(db, migrations.slice(cut));
}, 30_000);

afterAll(async () => runtime?.dispose());

beforeEach(async () => {
  for (const table of [
    "transactions",
    "ingestionSources",
    "groupChangeBatches",
    "mcpGrants",
    "ownerGroupVersions",
    "inboundEmails",
    "payees",
    "ownerPreferences",
    "ownerDailySpending",
    "ownerHomeState",
  ]) {
    await db.prepare(`DELETE FROM ${table} WHERE userId <> 'pre-migration'`).run();
  }
});

test("0014 migration preserves existing Gmail transactions, home triggers, and XOR provenance", async () => {
  const preserved = await db
    .prepare(
      "SELECT _id, emailId, sourceId, amountMinor, incoming FROM transactions WHERE userId = 'pre-migration'",
    )
    .first();
  expect(preserved).toEqual({
    _id: "tx-pre",
    emailId: "email-1",
    sourceId: null,
    amountMinor: 5000000,
    incoming: 0,
  });

  await expect(
    db
      .prepare(
        `INSERT INTO transactions (userId,_id,_creationTime,emailId,sourceId,amountMinor,currency,direction,counterparty,payeeKey,occurredAt,parserId)
         VALUES ('alice','bad-none',1,NULL,NULL,1000,'IDR','debit','Shop','SHOP',1756702800000,'manual')`,
      )
      .run(),
  ).rejects.toThrow();
});

test("draft, edit, soft-dedupe, idempotent commit, home rollup triggers, reject, and Owner isolation work in D1", async () => {
  const alice = new Ingestion(db, "alice");
  const bob = new Ingestion(db, "bob");
  const now = Date.parse("2026-09-10T12:00:00+07:00");

  await db.batch([
    db.prepare(
      `INSERT INTO inboundEmails (userId,_id,_creationTime,gmailMessageId,mailbox,"from",subject,receivedAt,parse)
       VALUES ('alice','em-1',0,'gm-1','alice@example.com','bca@bca.co.id','Journal',0,'{"status":"unrecognized"}')`,
    ),
    db
      .prepare(
        `INSERT INTO transactions (userId,_id,_creationTime,emailId,sourceId,amountMinor,currency,direction,counterparty,payeeKey,occurredAt,parserId,reference)
         VALUES ('alice','tx-gmail',0,'em-1',NULL,4500000,'IDR','debit','Kopi Kenangan','KOPI KENANGAN',?,'bca','ref-1')`,
      )
      .bind(Date.parse("2026-09-10T09:30:00+07:00")),
  ]);

  const created = await alice.createDraft(
    {
      kind: "voice",
      amountMinor: 4_500_000,
      currency: "IDR",
      direction: "debit",
      counterparty: "Kopi Kenangan",
      occurredDate: "2026-09-10",
    },
    { now },
  );
  expect(created.draft.status).toBe("draft");
  expect(created.draft.suggestedGroupId).toBe("food");
  expect(created.draft.suggestionSource).toBe("deterministic");
  expect(created.duplicates).toHaveLength(1);
  expect(created.duplicates[0]?.reason).toBe("same_day_payee_amount");

  await expect(alice.commitDraft(created.draft.id, { now })).rejects.toThrow(/duplicate/i);
  await expect(bob.commitDraft(created.draft.id, { allowDuplicate: true, now })).rejects.toThrow(
    /not found/i,
  );

  const edited = await alice.updateDraft(
    {
      id: created.draft.id,
      amountMinor: 3_800_000,
      counterparty: "Warteg Kharisma Bahari",
    },
    { now },
  );
  expect(edited.draft.amountMinor).toBe(3_800_000);
  expect(edited.draft.payeeKey).toBe(payeeKey("Warteg Kharisma Bahari"));
  expect(edited.draft.suggestedGroupId).toBe("food");
  expect(edited.duplicates).toHaveLength(0);

  const firstCommit = await alice.commitDraft(created.draft.id, {
    groupId: "food",
    now,
  });
  expect(firstCommit.alreadyCommitted).toBe(false);
  expect(firstCommit.draft.status).toBe("committed");

  const retryCommit = await alice.commitDraft(created.draft.id, { now });
  expect(retryCommit.alreadyCommitted).toBe(true);
  expect(retryCommit.transactionId).toBe(firstCommit.transactionId);

  await expect(alice.rejectDraft(created.draft.id, { now })).rejects.toThrow(/committed/i);

  const ledger = new Ledger(db, "alice");
  const month = await ledger.month({ month: "2026-09", throughDay: 10 });
  expect(month.spentMinor).toBe(4_500_000 + 3_800_000);
  expect(month.transactions).toHaveLength(2);
  expect((await ledger.payee("WARTEG KHARISMA BAHARI", "2026-09-10")).group).toBe("food");

  // Verify 0008 home rollup triggers stayed intact across the 0014 rebuild.
  const daily = await db
    .prepare(
      "SELECT spentMinor, txCount FROM ownerDailySpending WHERE userId = 'alice' AND date = '2026-09-10'",
    )
    .first();
  expect(daily).toEqual({ spentMinor: 8_300_000, txCount: 2 });
  await checkHome(db, now + 60 * 60_000);
  const homeCheck = await db.prepare("SELECT SUM(repairs) AS repairs FROM homeChecks").first<{
    repairs: number | null;
  }>();
  expect(homeCheck?.repairs ?? 0).toBe(0);

  const unwanted = await alice.createDraft(
    {
      kind: "manual",
      amountMinor: 1_500_000,
      currency: "IDR",
      direction: "debit",
      counterparty: "Parking",
      occurredDate: "2026-09-10",
    },
    { now },
  );
  const rejected = await alice.rejectDraft(unwanted.draft.id, { now });
  expect(rejected.status).toBe("rejected");
  await expect(alice.commitDraft(unwanted.draft.id, { now })).rejects.toThrow(/rejected/i);
});

const now = Date.parse("2026-09-10T12:00:00+07:00");
const caller: McpOwner = {
  userId: "alice",
  clientId: "client-ai",
  consentId: "consent-alice",
  scopes: ["fud:write"],
};
const grocery = {
  kind: "voice",
  amountMinor: 6_400_000,
  currency: "IDR",
  direction: "debit",
  counterparty: "Grab",
  occurredDate: "2026-09-10",
} as const;

function payeeRow(name: string) {
  return db
    .prepare('SELECT "group", ownerConfirmed FROM payees WHERE userId = ? AND name = ?')
    .bind("alice", payeeKey(name))
    .first();
}

test("commit without groupId saves the suggested Group; null saves nothing", async () => {
  const alice = new Ingestion(db, "alice");
  const suggested = await alice.createDraft(grocery, { now });
  expect(suggested.draft.suggestedGroupId).toBe("transport");
  await alice.commitDraft(suggested.draft.id, { now });
  expect(await payeeRow("Grab")).toEqual({ group: "transport", ownerConfirmed: 1 });

  const declined = await alice.createDraft(
    { ...grocery, counterparty: "Kopi Kenangan", amountMinor: 4_500_000 },
    { now },
  );
  expect(declined.draft.suggestedGroupId).toBe("food");
  await alice.commitDraft(declined.draft.id, { groupId: null, now });
  expect(await payeeRow("Kopi Kenangan")).toBeNull();
});

test("an explicit groupId overrides the suggestion, and an existing Payee keeps its Group", async () => {
  const alice = new Ingestion(db, "alice");
  const first = await alice.createDraft(grocery, { now });
  await alice.commitDraft(first.draft.id, { groupId: "shopping", now });
  expect(await payeeRow("Grab")).toEqual({ group: "shopping", ownerConfirmed: 1 });

  const second = await alice.createDraft({ ...grocery, amountMinor: 7_000_000 }, { now });
  await alice.commitDraft(second.draft.id, { groupId: "transport", now });
  expect(await payeeRow("Grab")).toEqual({ group: "shopping", ownerConfirmed: 1 });
});

test("MCP commit saves the suggestion unconfirmed and never assigns My accounts", async () => {
  const alice = new Ingestion(db, "alice");
  const suggested = await alice.createDraft(grocery, { now, caller });
  await alice.commitDraft(suggested.draft.id, { now, caller });
  expect(await payeeRow("Grab")).toEqual({ group: "transport", ownerConfirmed: 0 });

  const own = await alice.createDraft(
    {
      ...grocery,
      counterparty: "Tabungan Sendiri",
      amountMinor: 9_000_000,
      suggestedGroupId: "own",
    },
    { now },
  );
  expect(own.draft.suggestedGroupId).toBe("own");
  const committed = await alice.commitDraft(own.draft.id, { now, caller });
  expect(committed.draft.status).toBe("committed");
  expect(await payeeRow("Tabungan Sendiri")).toBeNull();

  const explicit = await alice.createDraft({ ...grocery, amountMinor: 9_100_000 }, { now });
  await expect(
    alice.commitDraft(explicit.draft.id, { groupId: "own", now, caller }),
  ).rejects.toMatchObject({ status: 403 });
});

test("expired drafts leave the draft list and stale rows are deleted, committed rows stay", async () => {
  const alice = new Ingestion(db, "alice");
  const day = 24 * 60 * 60 * 1000;
  const old = now - 2 * day;
  const expired = await alice.createDraft(grocery, { now: old });
  const rejected = await alice.createDraft({ ...grocery, amountMinor: 1_000_000 }, { now: old });
  await alice.rejectDraft(rejected.draft.id, { now: old });
  const committed = await alice.createDraft({ ...grocery, amountMinor: 2_000_000 }, { now: old });
  await alice.commitDraft(committed.draft.id, { now: old });
  const live = await alice.createDraft({ ...grocery, amountMinor: 3_000_000 }, { now });

  expect((await alice.listDrafts({ now })).map(({ id }) => id)).toEqual([live.draft.id]);
  expect((await alice.listDrafts({ status: "rejected", now })).map(({ id }) => id)).toEqual([
    rejected.draft.id,
  ]);
  await expect(alice.commitDraft(expired.draft.id, { now })).rejects.toMatchObject({ status: 409 });

  await pruneStaleDrafts(db, now);
  const rows = await db
    .prepare("SELECT id FROM ingestionSources WHERE userId = 'alice' ORDER BY id")
    .all<{ id: string }>();
  expect(rows.results.map(({ id }) => id).sort()).toEqual(
    [committed.draft.id, live.draft.id].sort(),
  );
  const transactions = await db
    .prepare("SELECT COUNT(*) AS n FROM transactions WHERE userId = 'alice'")
    .first<{ n: number }>();
  expect(transactions?.n).toBe(1);
});

test("reject, update and commit refuse a draft made under an older grant", async () => {
  const alice = new Ingestion(db, "alice");
  const stale = await alice.createDraft(grocery, { now, caller });
  await new GroupChanges(db, "alice").setAccess(caller.consentId, "write");

  await expect(alice.rejectDraft(stale.draft.id, { now, caller })).rejects.toMatchObject({
    status: 403,
  });
  await expect(
    alice.updateDraft({ id: stale.draft.id, notes: "x" }, { now, caller }),
  ).rejects.toMatchObject({ status: 403 });
  await expect(alice.commitDraft(stale.draft.id, { now, caller })).rejects.toMatchObject({
    status: 403,
  });
  expect((await alice.listDrafts({ now })).map(({ status }) => status)).toEqual(["draft"]);
  expect((await alice.rejectDraft(stale.draft.id, { now })).status).toBe("rejected");
});

test("parseCsvImport and mediaSpec parse Indonesian and US exports deterministically", () => {
  expect(mediaSpec("audio/ogg; codecs=opus")?.kind).toBe("voice");
  expect(mediaSpec("image/jpeg")?.kind).toBe("receipt_image");
  expect(mediaSpec("application/pdf")?.kind).toBe("receipt_image");
  expect(mediaSpec("application/zip")).toBeNull();

  const csv = [
    "\uFEFFTanggal,Keterangan,Debit,Kredit,Ref",
    '10/09/2026,"Kopi Kenangan, GI","Rp 45.000","",TRX-1',
    "2026-09-11,Refund Tokopedia,,125.000,TRX-2",
    "bad-date,Broken,10000,,TRX-3",
  ].join("\r\n");

  const parsed = parseCsvImport(csv);
  expect(parsed.mapping).not.toBeNull();
  expect(parsed.rows).toEqual([
    {
      rowNumber: 2,
      amountMinor: 4_500_000,
      currency: "IDR",
      direction: "debit",
      counterparty: "Kopi Kenangan, GI",
      occurredDate: "2026-09-10",
      reference: "import:TRX-1",
    },
    {
      rowNumber: 3,
      amountMinor: 12_500_000,
      currency: "IDR",
      direction: "credit",
      counterparty: "Refund Tokopedia",
      occurredDate: "2026-09-11",
      reference: "import:TRX-2",
    },
  ]);
  expect(parsed.skipped).toEqual([{ rowNumber: 4, reason: "Unrecognized date." }]);
});
