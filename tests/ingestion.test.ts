// @vitest-environment node
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { mediaSpec, parseCsvImport } from "../domain/ingestion";
import { payeeKey } from "../domain/payee";
import { applyMigrations, migrations } from "../scripts/local-schema.mjs";
import { checkHome } from "../worker/home-check";
import { Ingestion } from "../worker/ingestion";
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
  const prior = migrations.filter((file) => file !== "0014_multi_source.sql");
  await applyMigrations(db, prior);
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
  await applyMigrations(db, ["0014_multi_source.sql"]);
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
