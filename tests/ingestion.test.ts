// @vitest-environment node
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, expect, test } from "vitest";
import { draftLine, mediaSpec, parseCsvImport } from "../domain/ingestion";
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

test("createDrafts writes every draft in order and writes none when one fails", async () => {
  const alice = new Ingestion(db, "alice");
  const rows = () =>
    db.prepare("SELECT COUNT(*) AS n FROM ingestionSources WHERE userId = 'alice'").first("n");
  const inputs = [
    { ...grocery, counterparty: "Kopi", amountMinor: 2_500_000 },
    { ...grocery, counterparty: "Parkir", amountMinor: 500_000 },
    { ...grocery, counterparty: "Bensin", amountMinor: 5_000_000 },
  ];

  const created = await alice.createDrafts(inputs, { now, caller });
  expect(created.map(({ draft }) => draft.counterparty)).toEqual(["Kopi", "Parkir", "Bensin"]);
  expect(await rows()).toBe(3);
  expect((await alice.listDrafts({ now })).map(({ id }) => id).sort()).toEqual(
    created.map(({ draft }) => draft.id).sort(),
  );

  const invalid = [inputs[0], { ...inputs[1], amountMinor: 0 }];
  await expect(alice.createDrafts(invalid, { now: now + 1 })).rejects.toThrow();
  const id = crypto.randomUUID();
  await expect(
    alice.createDrafts(inputs, { now: now + 2, ids: [id, id, crypto.randomUUID()] }),
  ).rejects.toThrow();
  expect(await rows()).toBe(3);
  await expect(
    alice.createDrafts([{ ...grocery, suggestedGroupId: "own" }], { caller }),
  ).rejects.toMatchObject({ status: 403 });
  expect(await rows()).toBe(3);
});

test("expired drafts leave the draft list and stale rows are deleted, committed rows stay", async () => {
  const alice = new Ingestion(db, "alice");
  const day = 24 * 60 * 60 * 1000;
  const old = now - 2 * day;
  const stale = { ...grocery, occurredDate: "2026-09-08" };
  const expired = await alice.createDraft(stale, { now: old });
  const rejected = await alice.createDraft({ ...stale, amountMinor: 1_000_000 }, { now: old });
  await alice.rejectDraft(rejected.draft.id, { now: old });
  const committed = await alice.createDraft({ ...stale, amountMinor: 2_000_000 }, { now: old });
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
      occurredTime: null,
      occurredAt: Date.parse("2026-09-10T12:00:00+07:00"),
      reference: "import:TRX-1",
    },
    {
      rowNumber: 3,
      amountMinor: 12_500_000,
      currency: "IDR",
      direction: "credit",
      counterparty: "Refund Tokopedia",
      occurredDate: "2026-09-11",
      occurredTime: null,
      occurredAt: Date.parse("2026-09-11T12:00:00+07:00"),
      reference: "import:TRX-2",
    },
  ]);
  expect(parsed.skipped).toEqual([{ rowNumber: 4, reason: "Unrecognized date." }]);
});

const received = Date.parse("2026-09-10T08:15:30+07:00");
const oldReceipt = {
  ...grocery,
  counterparty: "Alfamart",
  occurredDate: "2024-07-18",
  occurredTime: "08:49",
};

test("a draft keeps the stated time, or takes the received time today and noon on another day", async () => {
  const alice = new Ingestion(db, "alice");
  const stated = await alice.createDraft({ ...grocery, occurredTime: "07:00" }, { now: received });
  expect(stated.draft.occurredAt).toBe(Date.parse("2026-09-10T07:00:00+07:00"));
  expect(stated.draft.occurredTime).toBe("07:00");

  const live = await alice.createDraft(grocery, { now: received });
  expect(live.draft.occurredAt).toBe(received);
  expect(live.draft.occurredTime).toBeNull();

  const yesterday = await alice.createDraft(
    { ...grocery, occurredDate: "2026-09-09" },
    { now: received },
  );
  expect(yesterday.draft.occurredAt).toBe(Date.parse("2026-09-09T12:00:00+07:00"));
  expect(yesterday.dateWarning).toBeNull();
});

test("a date older than 7 days or after today carries a warning and needs confirmDate to commit", async () => {
  const alice = new Ingestion(db, "alice");
  const old = await alice.createDraft(oldReceipt, { now: received });
  expect(old.draft.occurredAt).toBe(Date.parse("2024-07-18T08:49:00+07:00"));
  expect(old.dateWarning).toEqual({
    occurredDate: "2024-07-18",
    today: "2026-09-10",
    daysFromToday: -784,
    message:
      "⚠️ Tanggal transaksi ini 18 Juli 2024, bukan hari ini (10 September 2026). Simpan di tanggal itu, atau pakai tanggal hari ini?",
  });

  await expect(alice.commitDraft(old.draft.id, { now: received, caller })).rejects.toMatchObject({
    status: 409,
    message: old.dateWarning?.message,
  });
  const committed = await alice.commitDraft(old.draft.id, {
    confirmDate: true,
    now: received,
    caller,
  });
  expect(committed.alreadyCommitted).toBe(false);
  const saved = await db
    .prepare("SELECT occurredAt FROM transactions WHERE userId = 'alice' AND _id = ?")
    .bind(committed.transactionId)
    .first<{ occurredAt: number }>();
  expect(saved?.occurredAt).toBe(Date.parse("2024-07-18T08:49:00+07:00"));

  const retry = await alice.commitDraft(old.draft.id, { now: received, caller });
  expect(retry.alreadyCommitted).toBe(true);
});

test("the window is 7 days back and none ahead", async () => {
  const alice = new Ingestion(db, "alice");
  const warn = async (occurredDate: string) =>
    (
      await alice.createDraft(
        { ...grocery, amountMinor: 1_000_000 + Number(occurredDate.slice(8)), occurredDate },
        { now: received },
      )
    ).dateWarning?.daysFromToday ?? null;
  expect(await warn("2026-09-03")).toBeNull();
  expect(await warn("2026-09-02")).toBe(-8);
  expect(await warn("2026-09-11")).toBe(1);
});

test("update_draft recomputes the time, and a date back to today clears the warning", async () => {
  const alice = new Ingestion(db, "alice");
  const old = await alice.createDraft(oldReceipt, { now: received });
  expect(old.dateWarning).not.toBeNull();

  const retimed = await alice.updateDraft(
    { id: old.draft.id, occurredTime: "19:30" },
    { now: received },
  );
  expect(retimed.draft.occurredAt).toBe(Date.parse("2024-07-18T19:30:00+07:00"));
  expect(retimed.dateWarning?.occurredDate).toBe("2024-07-18");

  const redated = await alice.updateDraft(
    { id: old.draft.id, occurredDate: "2024-07-19" },
    { now: received },
  );
  expect(redated.draft.occurredAt).toBe(Date.parse("2024-07-19T19:30:00+07:00"));

  const today = await alice.updateDraft(
    { id: old.draft.id, occurredDate: "2026-09-10" },
    { now: received },
  );
  expect(today.draft.occurredAt).toBe(Date.parse("2026-09-10T19:30:00+07:00"));
  expect(today.dateWarning).toBeNull();
  await alice.commitDraft(old.draft.id, { now: received });

  const noTime = await alice.createDraft(
    { ...oldReceipt, occurredTime: undefined, amountMinor: 2_000_000 },
    { now: received },
  );
  const cleared = await alice.updateDraft(
    { id: noTime.draft.id, occurredDate: "2026-09-10" },
    { now: received },
  );
  expect(cleared.draft.occurredAt).toBe(received);
  expect(cleared.dateWarning).toBeNull();
});

test("a draft stored before occurredTime existed still reads and commits", async () => {
  const alice = new Ingestion(db, "alice");
  const created = await alice.createDraft(grocery, { now: received });
  const stored = await db
    .prepare("SELECT extraction FROM ingestionSources WHERE userId = 'alice' AND id = ?")
    .bind(created.draft.id)
    .first<{ extraction: string }>();
  const { occurredTime: _dropped, ...legacy } = JSON.parse(stored?.extraction ?? "{}");
  await db
    .prepare("UPDATE ingestionSources SET extraction = ? WHERE userId = 'alice' AND id = ?")
    .bind(JSON.stringify(legacy), created.draft.id)
    .run();
  expect((await alice.listDrafts({ now: received }))[0]?.occurredTime).toBeNull();
  expect((await alice.commitDraft(created.draft.id, { now: received })).alreadyCommitted).toBe(
    false,
  );
});

async function commitGrocery(counterparty: string, amountMinor: number = grocery.amountMinor) {
  const alice = new Ingestion(db, "alice");
  const created = await alice.createDraft({ ...grocery, counterparty, amountMinor }, { now });
  const committed = await alice.commitDraft(created.draft.id, { now });
  return { draft: created.draft.id, transactionId: committed.transactionId };
}
const dayTotal = () =>
  db
    .prepare(
      "SELECT txCount FROM ownerDailySpending WHERE userId = 'alice' AND date = '2026-09-10'",
    )
    .first("txCount");

test("deleting a committed Transaction keeps its source committed, and a commit retry says the Transaction was deleted", async () => {
  const alice = new Ingestion(db, "alice");
  const ledger = new Ledger(db, "alice");
  const { draft, transactionId } = await commitGrocery("Warung Delete");
  expect(await dayTotal()).toBe(1);

  await ledger.deleteTransaction(transactionId);

  expect(await dayTotal()).toBeNull();
  expect(
    await db
      .prepare("SELECT COUNT(*) AS n FROM liveTransactions WHERE userId = 'alice'")
      .first("n"),
  ).toBe(0);
  expect(
    await db
      .prepare(
        "SELECT status, transactionId FROM ingestionSources WHERE userId = 'alice' AND id = ?",
      )
      .bind(draft)
      .first(),
  ).toEqual({ status: "committed", transactionId });
  await expect(alice.commitDraft(draft, { now })).rejects.toThrow(/Transaction was deleted/);
  expect(await alice.listDrafts({ status: "committed", now })).toEqual([]);
  expect(await dayTotal()).toBeNull();

  const other = await alice.createDraft({ ...grocery, counterparty: "Warung Kept" }, { now });
  await alice.rejectDraft(other.draft.id, { now });
  await expect(alice.commitDraft(other.draft.id, { now })).rejects.toThrow(/already rejected/);
});

test("a deleted Transaction no longer makes the same payment a soft duplicate", async () => {
  const alice = new Ingestion(db, "alice");
  const { transactionId } = await commitGrocery("Warung Twice");
  const twice = { ...grocery, counterparty: "Warung Twice" };
  expect((await alice.createDraft(twice, { now })).duplicates).toHaveLength(1);

  await new Ledger(db, "alice").deleteTransaction(transactionId);

  const again = await alice.createDraft(twice, { now });
  expect(again.duplicates).toEqual([]);
  await expect(alice.commitDraft(again.draft.id, { now })).resolves.toMatchObject({
    alreadyCommitted: false,
  });
  expect(await dayTotal()).toBe(1);
});

test("the prune keeps a deleted source Transaction and its deletion mark", async () => {
  const { transactionId } = await commitGrocery("Warung Prune");
  await commitGrocery("Warung Stays", 7_000_000);
  await new Ledger(db, "alice").deleteTransaction(transactionId);
  const revision = await db
    .prepare("SELECT revision FROM ownerHomeState WHERE userId = 'alice'")
    .first("revision");

  await pruneStaleDrafts(db, Number.MAX_SAFE_INTEGER);

  expect(await dayTotal()).toBe(1);
  expect(
    await db
      .prepare("SELECT revision FROM ownerHomeState WHERE userId = 'alice'")
      .first("revision"),
  ).toBe(revision);
  expect(
    await db
      .prepare("SELECT deletedBy FROM transactions WHERE _id = ?")
      .bind(transactionId)
      .first("deletedBy"),
  ).toBe("owner");
});

test("draftLine reads as one Indonesian line in Jakarta time", () => {
  const base = {
    counterparty: "Guardian",
    amountMinor: 19_700_000,
    currency: "IDR",
    direction: "debit",
    // 16:30 UTC is already the next day in Jakarta.
    occurredAt: Date.parse("2026-12-16T16:30:00Z"),
  } as const;
  expect(draftLine(base, "personal")).toBe(
    "Guardian · Rp 197.000 · Perawatan diri · 16 Des 2026, 23.30",
  );
  expect(draftLine({ ...base, occurredAt: Date.parse("2026-12-16T17:05:00Z") }, null)).toBe(
    "Guardian · Rp 197.000 · Belum dikelompokkan · 17 Des 2026, 00.05",
  );
  expect(
    draftLine({ ...base, direction: "credit", currency: "USD", amountMinor: 1250 }, "shopping"),
  ).toBe("Guardian · +USD 12,50 · Belanja · 16 Des 2026, 23.30");
});

test("draft and save results carry the line to send, and saving names the category that was saved", async () => {
  const alice = new Ingestion(db, "alice");
  const created = await alice.createDraft(
    { ...grocery, counterparty: "Toko Roti", occurredTime: "07:15" },
    { now },
  );
  expect(created.summaryText).toBe(
    "Toko Roti · Rp 64.000 · Belum dikelompokkan · 10 Sep 2026, 07.15",
  );
  const saved = await alice.commitDraft(created.draft.id, { now, groupId: "food" });
  expect(saved.summaryText).toBe(
    "Tercatat: Toko Roti · Rp 64.000 · Makan & minum · 10 Sep 2026, 07.15",
  );
  const retried = await alice.commitDraft(created.draft.id, { now });
  expect(retried).toMatchObject({ alreadyCommitted: true, summaryText: saved.summaryText });
  const bare = await alice.createDraft(
    { ...grocery, counterparty: "Warung Tanpa", amountMinor: 1_500_000 },
    { now },
  );
  const unsaved = await alice.commitDraft(bare.draft.id, { now, groupId: null });
  expect(unsaved.summaryText).toContain("· Belum dikelompokkan ·");
});
