// @vitest-environment node
import { applyMigrations, migrations } from "../scripts/local-schema.mjs";
import type { D1Database } from "@cloudflare/workers-types";
import { Miniflare } from "miniflare";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import { journalFor } from "../app/daily";
import type { GroupId } from "../domain/groups";
import { payeeKey } from "../domain/payee";
import { defaultPolicy, type SpendingPolicy } from "../domain/spendingPolicy";
import { needsTransferCheck } from "../domain/spendingRules";
import { appleFixtures } from "./fixtures/apple";
import { jakartaDate } from "../domain/spendingRules";
import { buildFictionalMerchants } from "../scripts/bench-home.mjs";
import { GroupChanges } from "../worker/group-changes";
import { homeQueries, readHome, readRevision, reconcileHome, type HomeData } from "../worker/home";
import { Ledger } from "../worker/ledger";
import { restorePolicy } from "../worker/spending-policy";

function jakartaTs(isoLocal: string) {
  return Date.parse(`${isoLocal}+07:00`);
}

type SeedTx = {
  userId: string;
  id: string;
  counterparty: string;
  amountMinor: number;
  occurredAt: number;
  direction?: "debit" | "credit";
  currency?: string;
  parserId?: string;
  bankTransfer?: boolean;
  receivedMoney?: boolean;
  reference?: string;
};

async function seedTransaction(db: D1Database, tx: SeedTx) {
  const emailId = `email-${tx.id}`;
  await db.batch([
    db
      .prepare(
        `INSERT INTO inboundEmails (userId, _id, _creationTime, gmailMessageId, mailbox, "from", subject, receivedAt, parse)
         VALUES (?, ?, ?, ?, ?, 'bca@bca.co.id', 'Internet Transaction Journal', ?, ?)`,
      )
      .bind(
        tx.userId,
        emailId,
        tx.occurredAt,
        `msg-${tx.id}`,
        `${tx.userId}@gmail.example.com`,
        tx.occurredAt,
        JSON.stringify({ status: "parsed", transactionId: tx.id }),
      ),
    db
      .prepare(
        `INSERT INTO transactions
         (userId, _id, _creationTime, emailId, amountMinor, currency, direction, counterparty, payeeKey, occurredAt, parserId, reference, bankTransfer, receivedMoney)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      )
      .bind(
        tx.userId,
        tx.id,
        tx.occurredAt,
        emailId,
        tx.amountMinor,
        tx.currency ?? "IDR",
        tx.direction ?? "debit",
        tx.counterparty,
        payeeKey(tx.counterparty),
        tx.occurredAt,
        tx.parserId ?? "bca",
        tx.reference ?? null,
        Number(tx.bankTransfer === true),
        Number(tx.receivedMoney === true),
      ),
  ]);
}

async function seedConnection(
  db: D1Database,
  userId: string,
  consentFrom: number,
  mailbox = `${userId}@gmail.example.com`,
) {
  await db
    .prepare(
      `INSERT INTO gmailConnections (userId, id, emailAddress, sources, days, consentFrom, tokens, syncedThrough)
       VALUES (?, ?, ?, '["bca"]', 30, ?, 'v1.a.b', ?)`,
    )
    .bind(userId, `conn-${userId}`, mailbox, consentFrom, consentFrom)
    .run();
}

async function expectParityWithDashboard(db: D1Database, userId: string, today: string) {
  const month = today.slice(0, 7);
  const [home, dashboard] = await Promise.all([
    readHome(db, userId, today),
    new Ledger(db, userId).dashboard(month, today),
  ]);
  const journal = journalFor(dashboard.data.transactions, today);
  const expectedDays = journal.days.map((day) => ({
    date: day.date,
    spentMinor: day.amountMinor === 0 ? 0 : day.amountMinor,
    count: day.transactions.length,
  }));
  const expectedTransactions = journal.days.flatMap((day, index) =>
    day.transactions.slice(0, index === 0 ? 6 : 3),
  );
  const expectedTransfer =
    dashboard.data.transactions.find((row) => needsTransferCheck(row, dashboard.data.rules)) ??
    null;

  expect(home.today).toBe(today);
  expect(home.spentMinor).toBe(dashboard.data.spentMinor === 0 ? 0 : dashboard.data.spentMinor);
  expect(home.usualSpentMinor).toBe(
    dashboard.data.usualSpentMinor === null
      ? null
      : dashboard.data.usualSpentMinor === 0
        ? 0
        : dashboard.data.usualSpentMinor,
  );
  expect(home.rules).toEqual(dashboard.data.rules);
  expect(home.days).toEqual(expectedDays);
  expect(
    home.transactions.map(({ _id, group, amountMinor, direction, incoming, bankTransfer }) => ({
      _id,
      group,
      amountMinor,
      direction,
      incoming,
      bankTransfer,
    })),
  ).toEqual(
    expectedTransactions.map(({ _id, group, amountMinor, direction, incoming, bankTransfer }) => ({
      _id,
      group,
      amountMinor,
      direction,
      incoming,
      bankTransfer,
    })),
  );
  expect(home.transfer?._id ?? null).toBe(expectedTransfer?._id ?? null);
  expect(home.transfer?.group ?? null).toBe(expectedTransfer?.group ?? null);
  expect(home.failedToday).toBe(dashboard.failedToday);
  expect(home.onboarded).toBe(dashboard.preferences.onboarded);
  return home;
}

describe("home projection backfill", () => {
  test("0008_home.sql backfills existing records with exact parity across Jakarta boundaries, refunds, incoming, own, and foreign currencies", async () => {
    const runtime = new Miniflare({
      modules: true,
      script: "export default {fetch(){return new Response('ok')}}",
      compatibilityDate: "2026-07-30",
      d1Databases: ["DB"],
    });
    try {
      const db = await runtime.getD1Database("DB");
      await applyMigrations(
        db,
        migrations.filter((file) => file < "0008"),
      );

      await db
        .prepare('INSERT INTO payees (userId, name, "group") VALUES (?, ?, ?)')
        .bind("alice", payeeKey("My Savings"), "own")
        .run();
      await db
        .prepare('INSERT INTO payees (userId, name, "group") VALUES (?, ?, ?)')
        .bind("alice", payeeKey("Kopi Kenangan"), "food")
        .run();
      await db
        .prepare("INSERT INTO ownerPreferences (userId, groups) VALUES (?, ?)")
        .bind("alice", JSON.stringify(["food", "transport"]))
        .run();

      // Seed 4 prior months + current month (2026-10-15) BEFORE applying 0008_home.sql.
      const preRows: SeedTx[] = [
        // Prior month 1: 2026-06 (normal + refund)
        {
          userId: "alice",
          id: "p6-1",
          counterparty: "Kopi Kenangan",
          amountMinor: 500_000,
          occurredAt: jakartaTs("2026-06-05T10:00:00"),
        },
        {
          userId: "alice",
          id: "p6-2",
          counterparty: "Kopi Kenangan",
          amountMinor: 100_000,
          direction: "credit",
          occurredAt: jakartaTs("2026-06-10T10:00:00"),
        },
        // Prior month 2: 2026-07 (own only -> still qualifies with 0 spent)
        {
          userId: "alice",
          id: "p7-1",
          counterparty: "My Savings",
          amountMinor: 9_000_000,
          occurredAt: jakartaTs("2026-07-08T10:00:00"),
        },
        // Prior month 3: 2026-08 (incoming only -> must NOT qualify)
        {
          userId: "alice",
          id: "p8-1",
          counterparty: "Cash ATM",
          amountMinor: 5_000_000,
          direction: "credit",
          parserId: "bca-cash",
          occurredAt: jakartaTs("2026-08-03T10:00:00"),
        },
        // Prior month 4: 2026-09 (USD + debit after day 15 + normal debit before day 15)
        {
          userId: "alice",
          id: "p9-1",
          counterparty: "App Store",
          amountMinor: 999,
          currency: "USD",
          occurredAt: jakartaTs("2026-09-02T10:00:00"),
        },
        {
          userId: "alice",
          id: "p9-2",
          counterparty: "Kopi Kenangan",
          amountMinor: 600_000,
          occurredAt: jakartaTs("2026-09-15T23:59:59.999"),
        },
        {
          userId: "alice",
          id: "p9-3",
          counterparty: "Kopi Kenangan",
          amountMinor: 900_000,
          occurredAt: jakartaTs("2026-09-16T00:00:00.000"),
        },
        // Current month: 2026-10 with Jakarta midnight boundary (2026-10-14 23:59:59.999 vs 2026-10-15 00:00:00.000)
        {
          userId: "alice",
          id: "c-1",
          counterparty: "Kopi Kenangan",
          amountMinor: 250_000,
          occurredAt: jakartaTs("2026-10-14T23:59:59.999"),
        },
        {
          userId: "alice",
          id: "c-2",
          counterparty: "My Savings",
          amountMinor: 4_000_000,
          occurredAt: jakartaTs("2026-10-15T00:00:00.000"),
        },
        {
          userId: "alice",
          id: "c-3",
          counterparty: "Employer",
          amountMinor: 8_000_000,
          direction: "credit",
          receivedMoney: true,
          occurredAt: jakartaTs("2026-10-15T09:00:00"),
        },
        {
          userId: "alice",
          id: "c-4",
          counterparty: "Kopi Kenangan",
          amountMinor: 300_000,
          occurredAt: jakartaTs("2026-10-15T12:00:00"),
        },
        {
          userId: "alice",
          id: "c-5",
          counterparty: "Kopi Kenangan",
          amountMinor: 50_000,
          direction: "credit",
          occurredAt: jakartaTs("2026-10-15T14:00:00"),
        },
        // Another owner must stay isolated
        {
          userId: "bob",
          id: "b-1",
          counterparty: "Bob Shop",
          amountMinor: 7_777_700,
          occurredAt: jakartaTs("2026-10-15T10:00:00"),
        },
      ];
      for (const tx of preRows) await seedTransaction(db, tx);

      await applyMigrations(
        db,
        migrations.filter((file) => file >= "0008"),
      );

      expect(await readRevision(db, "alice")).toBe("1");
      expect(await readRevision(db, "bob")).toBe("1");
      expect(await readRevision(db, "brand-new")).toBe("0");

      const home = await expectParityWithDashboard(db, "alice", "2026-10-15");
      // 2026-10-14: 250_000 (count 1); 2026-10-15: 300_000 - 50_000 = 250_000 (count 4, incl own + incoming)
      expect(home.spentMinor).toBe(500_000);
      // Qualifying prior months: 2026-06 (400_000), 2026-07 (0), 2026-09 (600_000) -> median = 400_000
      expect(home.usualSpentMinor).toBe(400_000);
      expect(home.days).toEqual([
        { date: "2026-10-15", spentMinor: 250_000, count: 4 },
        { date: "2026-10-14", spentMinor: 250_000, count: 1 },
      ]);

      const freshHome = await readHome(db, "brand-new", "2026-10-15");
      expect(freshHome).toEqual({
        revision: "0",
        today: "2026-10-15",
        spentMinor: 0,
        usualSpentMinor: null,
        rules: defaultPolicy,
        days: [],
        transactions: [],
        transfer: null,
        failedToday: 0,
        onboarded: false,
      });
    } finally {
      await runtime.dispose();
    }
  }, 30_000);
});

describe("home projection triggers, bounded reads, and reconcile", () => {
  let runtime: Miniflare;
  let db: D1Database;

  beforeAll(async () => {
    runtime = new Miniflare({
      modules: true,
      script: "export default {fetch(){return new Response('ok')}}",
      compatibilityDate: "2026-07-30",
      d1Databases: ["DB"],
    });
    db = await runtime.getD1Database("DB");
    await applyMigrations(db);
  }, 30_000);

  afterAll(async () => {
    await runtime?.dispose();
  });

  beforeEach(async () => {
    await db.batch(
      [
        "groupChangeBatches",
        "mcpGrants",
        "ownerGroupVersions",
        "transactions",
        "grabReceipts",
        "inboundEmails",
        "payees",
        "ownerPreferences",
        "ownerSpendingRules",
        "repeatingPaymentEnds",
        "pushSubscriptions",
        "monthAlerts",
        "gmailConnections",
        "gmailStates",
        "ownerDailySpending",
        "ownerHomeState",
      ].map((table) => db.prepare(`DELETE FROM ${table}`)),
    );
  });

  test("bounded 6/3/3 active days, transfer check outside visible rows, and automatic category skipping", async () => {
    const today = "2026-10-20";
    // 5 active days in October: day 20 (9 txs), day 19 (6 txs), day 18 (5 txs), day 15 (3 txs), day 10 (2 txs)
    // Plus a future tx on day 21 that must be excluded.
    const dayCounts: [string, number][] = [
      ["2026-10-20", 9],
      ["2026-10-19", 6],
      ["2026-10-18", 5],
      ["2026-10-15", 3],
      ["2026-10-10", 2],
    ];
    for (const [date, count] of dayCounts) {
      for (let i = 0; i < count; i++) {
        const hour = String(8 + i).padStart(2, "0");
        await seedTransaction(db, {
          userId: "alice",
          id: `tx-${date}-${i}`,
          counterparty: i === 0 ? "INDOMARET SUDIRMAN" : `Merchant ${date} ${i}`,
          amountMinor: 100_000 * (i + 1),
          occurredAt: jakartaTs(`${date}T${hour}:00:00`),
        });
      }
    }
    // Future transaction after today (must not appear)
    await seedTransaction(db, {
      userId: "alice",
      id: "tx-future",
      counterparty: "Future Shop",
      amountMinor: 9_999_900,
      occurredAt: jakartaTs("2026-10-21T00:00:00"),
      bankTransfer: true,
    });
    // Transfer on day 10 (outside top 3 active days!) that MUST be detected.
    await seedTransaction(db, {
      userId: "alice",
      id: "tx-transfer-hidden",
      counterparty: "BUDI SANTOSO",
      amountMinor: 30_000_000,
      occurredAt: jakartaTs("2026-10-10T18:00:00"),
      bankTransfer: true,
    });
    // Newer transfer on day 19 with automatic keyword category ("TOKOPEDIA" -> shopping) must be skipped.
    await seedTransaction(db, {
      userId: "alice",
      id: "tx-transfer-auto",
      counterparty: "TOKOPEDIA PAYMENT",
      amountMinor: 40_000_000,
      occurredAt: jakartaTs("2026-10-19T22:00:00"),
      bankTransfer: true,
    });
    // Even newer transfer on day 20 already assigned to "people" must be skipped.
    await seedTransaction(db, {
      userId: "alice",
      id: "tx-transfer-grouped",
      counterparty: "SITI RAHMA",
      amountMinor: 50_000_000,
      occurredAt: jakartaTs("2026-10-20T22:00:00"),
      bankTransfer: true,
    });
    await new Ledger(db, "alice").setPayeeGroup({ counterparty: "SITI RAHMA", group: "people" });

    const home = await expectParityWithDashboard(db, "alice", today);
    expect(home.days.map((d) => ({ date: d.date, count: d.count }))).toEqual([
      { date: "2026-10-20", count: 10 },
      { date: "2026-10-19", count: 7 },
      { date: "2026-10-18", count: 5 },
    ]);
    expect(home.transactions).toHaveLength(12); // 6 + 3 + 3
    expect(home.transactions.some((tx) => tx._id === "tx-transfer-hidden")).toBe(false);
    expect(home.transfer?._id).toBe("tx-transfer-hidden");
    expect(home.transfer?.group).toBeNull();
    // Automatic suggestion applied on visible row
    const autoRow = home.transactions.find((tx) => tx._id === "tx-transfer-auto");
    expect(autoRow?.group).toBe("shopping");

    // Automatically classified merchants may precede an unresolved transfer.
    for (let i = 0; i < 22; i++) {
      const minute = String(i).padStart(2, "0");
      await seedTransaction(db, {
        userId: "alice",
        id: `tx-auto-tr-${i}`,
        counterparty: `TOKOPEDIA STORE ${i}`,
        amountMinor: 35_000_000,
        occurredAt: jakartaTs(`2026-10-16T10:${minute}:00`),
        bankTransfer: true,
      });
    }
    const homePaged = await expectParityWithDashboard(db, "alice", today);
    expect(homePaged.transfer?._id).toBe("tx-transfer-hidden");
  }, 15_000);

  test("triggers keep daily sums, usualSpentMinor, and revision exact across imports, own changes, undo, deletes, and updates", async () => {
    const ledger = new Ledger(db, "alice");
    const changes = new GroupChanges(db, "alice");
    await seedConnection(db, "alice", jakartaTs("2026-01-01T00:00:00"));

    // Seed 4 prior months including a month with a transaction only after throughDay, and a net-negative refund month
    await seedTransaction(db, {
      userId: "alice",
      id: "m4",
      counterparty: "Rent Co",
      amountMinor: 1_000_000,
      occurredAt: jakartaTs("2026-04-28T10:00:00"),
    });
    await seedTransaction(db, {
      userId: "alice",
      id: "m5-1",
      counterparty: "Shop A",
      amountMinor: 200_000,
      occurredAt: jakartaTs("2026-05-05T10:00:00"),
    });
    await seedTransaction(db, {
      userId: "alice",
      id: "m5-2",
      counterparty: "Shop A",
      amountMinor: 500_000,
      direction: "credit",
      occurredAt: jakartaTs("2026-05-06T10:00:00"),
    });
    await seedTransaction(db, {
      userId: "alice",
      id: "m6-1",
      counterparty: "Vault Account",
      amountMinor: 800_000,
      occurredAt: jakartaTs("2026-06-03T10:00:00"),
    });
    await seedTransaction(db, {
      userId: "alice",
      id: "m7-1",
      counterparty: "Vault Account",
      amountMinor: 400_000,
      occurredAt: jakartaTs("2026-07-04T10:00:00"),
    });
    await seedTransaction(db, {
      userId: "alice",
      id: "m7-2",
      counterparty: "Shop B",
      amountMinor: 300_000,
      occurredAt: jakartaTs("2026-07-04T11:00:00"),
    });
    await seedTransaction(db, {
      userId: "alice",
      id: "m10-1",
      counterparty: "Vault Account",
      amountMinor: 1_200_000,
      occurredAt: jakartaTs("2026-10-10T09:00:00"),
    });
    await seedTransaction(db, {
      userId: "alice",
      id: "m10-2",
      counterparty: "Vault Account",
      amountMinor: 200_000,
      direction: "credit",
      occurredAt: jakartaTs("2026-10-10T10:00:00"),
    });
    await seedTransaction(db, {
      userId: "alice",
      id: "m10-3",
      counterparty: "Shop B",
      amountMinor: 150_000,
      occurredAt: jakartaTs("2026-10-10T11:00:00"),
    });

    let prevRev = Number(await readRevision(db, "alice"));
    await expectParityWithDashboard(db, "alice", "2026-10-10");

    // 1. Mark Vault Account as 'own' (excludes debit AND refund across current + historical months!)
    const ownBatchId = await ledger.setPayeeGroup({ counterparty: "Vault Account", group: "own" });
    expect(ownBatchId).not.toBeNull();
    let rev = Number(await readRevision(db, "alice"));
    expect(rev).toBeGreaterThan(prevRev);
    prevRev = rev;
    const afterOwn = await expectParityWithDashboard(db, "alice", "2026-10-10");
    expect(afterOwn.spentMinor).toBe(150_000);

    // 2. Insert a new transaction for already-'own' payee -> spentMinor stays unchanged, count increments
    await seedTransaction(db, {
      userId: "alice",
      id: "m10-4",
      counterparty: "Vault Account",
      amountMinor: 900_000,
      occurredAt: jakartaTs("2026-10-10T12:00:00"),
    });
    rev = Number(await readRevision(db, "alice"));
    expect(rev).toBeGreaterThan(prevRev);
    prevRev = rev;
    const afterOwnTx = await expectParityWithDashboard(db, "alice", "2026-10-10");
    expect(afterOwnTx.spentMinor).toBe(150_000);
    expect(afterOwnTx.days[0].count).toBe(4);

    // 3. Undo the 'own' group change via GroupChanges.undo -> restores ALL Vault Account txs (incl m10-4!)
    await changes.undo(ownBatchId!);
    rev = Number(await readRevision(db, "alice"));
    expect(rev).toBeGreaterThan(prevRev);
    prevRev = rev;
    const afterUndo = await expectParityWithDashboard(db, "alice", "2026-10-10");
    expect(afterUndo.spentMinor).toBe(150_000 + 1_200_000 - 200_000 + 900_000);

    // 4. Transition non-own ('food') -> 'own' -> 'people' -> null
    await ledger.setPayeeGroup({ counterparty: "Vault Account", group: "food" });
    await expectParityWithDashboard(db, "alice", "2026-10-10");
    await ledger.setPayeeGroup({ counterparty: "Vault Account", group: "own" });
    expect((await expectParityWithDashboard(db, "alice", "2026-10-10")).spentMinor).toBe(150_000);
    await ledger.setPayeeGroup({ counterparty: "Vault Account", group: "people" });
    expect((await expectParityWithDashboard(db, "alice", "2026-10-10")).spentMinor).toBe(2_050_000);
    await ledger.setPayeeGroup({ counterparty: "Vault Account", group: null });
    expect((await expectParityWithDashboard(db, "alice", "2026-10-10")).spentMinor).toBe(2_050_000);

    // 5. Update transaction amount and move to another Jakarta day
    await db
      .prepare(
        "UPDATE transactions SET amountMinor = ?, occurredAt = ? WHERE userId = ? AND _id = ?",
      )
      .bind(250_000, jakartaTs("2026-10-09T20:00:00"), "alice", "m10-3")
      .run();
    await expectParityWithDashboard(db, "alice", "2026-10-10");

    // 6. Delete parent inboundEmail (cascade deletes transaction & cleans up zero-count day row)
    await db
      .prepare("DELETE FROM inboundEmails WHERE userId = ? AND _id = ?")
      .bind("alice", "email-m10-3")
      .run();
    await expectParityWithDashboard(db, "alice", "2026-10-10");
    const dayRow = await db
      .prepare("SELECT * FROM ownerDailySpending WHERE userId = ? AND date = ?")
      .bind("alice", "2026-10-09")
      .first();
    expect(dayRow).toBeNull();
  }, 20000);

  test("short-month and last-day usualSpentMinor parity (Feb 28 and Mar 30)", async () => {
    // Months: 2025-10 (31d), 2025-11 (30d), 2025-12 (31d), 2026-01 (31d), 2026-02 (28d), 2026-03 (31d)
    const fixtures: SeedTx[] = [
      {
        userId: "alice",
        id: "o1",
        counterparty: "Shop",
        amountMinor: 100_000,
        occurredAt: jakartaTs("2025-10-10T10:00:00"),
      },
      {
        userId: "alice",
        id: "o2",
        counterparty: "Shop",
        amountMinor: 400_000,
        occurredAt: jakartaTs("2025-10-31T10:00:00"),
      },
      {
        userId: "alice",
        id: "n1",
        counterparty: "Shop",
        amountMinor: 200_000,
        occurredAt: jakartaTs("2025-11-30T10:00:00"),
      },
      {
        userId: "alice",
        id: "d1",
        counterparty: "Shop",
        amountMinor: 300_000,
        occurredAt: jakartaTs("2025-12-31T10:00:00"),
      },
      {
        userId: "alice",
        id: "j1",
        counterparty: "Shop",
        amountMinor: 600_000,
        occurredAt: jakartaTs("2026-01-31T10:00:00"),
      },
      {
        userId: "alice",
        id: "f1",
        counterparty: "Shop",
        amountMinor: 150_000,
        occurredAt: jakartaTs("2026-02-28T10:00:00"),
      },
      {
        userId: "alice",
        id: "mr1",
        counterparty: "Shop",
        amountMinor: 50_000,
        occurredAt: jakartaTs("2026-03-15T10:00:00"),
      },
    ];
    for (const tx of fixtures) await seedTransaction(db, tx);

    // On 2026-02-28 (last day of Feb), whole prior months (including day 31!) are compared
    await expectParityWithDashboard(db, "alice", "2026-02-28");
    // On 2026-03-30 (day 30 of 31), Feb caps at 28, Jan/Dec/Oct stop at day 30 (excluding day 31!)
    await expectParityWithDashboard(db, "alice", "2026-03-30");
    // On 2026-03-31 (last day of Mar), whole prior months are compared
    await expectParityWithDashboard(db, "alice", "2026-03-31");
  });

  test("revision bumps on rules, preferences, receipts, Grab receipts, and relevant Gmail changes (not token/lease churn)", async () => {
    const ledger = new Ledger(db, "alice");
    const today = "2026-10-15";

    const nextRev = async (prev: number) => {
      const cur = Number(await readRevision(db, "alice"));
      expect(cur).toBeGreaterThan(prev);
      return cur;
    };

    let rev = Number(await readRevision(db, "alice"));
    expect(rev).toBe(0);

    // Preferences change -> onboarded becomes true + revision bumps
    await ledger.savePreferences({ groups: ["food", "bills"] });
    rev = await nextRev(rev);
    expect((await readHome(db, "alice", today)).onboarded).toBe(true);

    // Spending rules change -> rules + transfer threshold update + revision bumps
    const customRules: SpendingPolicy = {
      usualPercent: 5,
      usualIdr: 2000,
      abovePercent: 15,
      aboveIdr: 60_000,
      alertPercent: 40,
      alertIdr: 100_000,
    };
    await db
      .prepare(
        "INSERT INTO ownerSpendingRules (userId, revision, rules, consentId, createdAt, action) VALUES (?, 1, ?, NULL, ?, 'set')",
      )
      .bind("alice", JSON.stringify(customRules), Date.now())
      .run();
    rev = await nextRev(rev);
    expect((await readHome(db, "alice", today)).rules).toEqual(customRules);

    await restorePolicy(db, "alice", 1, "reset");
    rev = await nextRev(rev);
    expect((await readHome(db, "alice", today)).rules).toEqual(defaultPolicy);

    // Gmail connection insert -> revision bumps
    await seedConnection(db, "alice", jakartaTs("2026-10-01T00:00:00"));
    rev = await nextRev(rev);

    // Token or lease-only update -> revision MUST NOT churn
    await db
      .prepare(
        "UPDATE gmailConnections SET tokens = 'v1.new.tok', leaseToken = 'lease-1', leaseUntil = 9999999999999, pageToken = 'p2', syncedThrough = 123456 WHERE userId = ?",
      )
      .bind("alice")
      .run();
    expect(Number(await readRevision(db, "alice"))).toBe(rev);

    // Sync progress is read from Gmail separately and must not invalidate Home.
    await db
      .prepare(
        "UPDATE gmailConnections SET lastImportedAt = ?,lastError='temporary',runId='some-run' WHERE userId = ?",
      )
      .bind(jakartaTs("2026-10-15T10:00:00"), "alice")
      .run();
    expect(Number(await readRevision(db, "alice"))).toBe(rev);
    await db
      .prepare("UPDATE gmailConnections SET consentFrom=consentFrom+1000 WHERE userId='alice'")
      .run();
    rev = await nextRev(rev);

    await db
      .prepare(
        `INSERT INTO inboundEmails (userId, _id, _creationTime, gmailMessageId, mailbox, "from", subject, receivedAt, parse)
         VALUES ('alice', 'fail-1', 1, 'gm-fail-1', 'alice@gmail.example.com', 'bca@bca.co.id', 'Internet Transaction Journal', ?, '{"status":"failed","reason":"broken"}')`,
      )
      .bind(jakartaTs("2026-10-15T11:00:00"))
      .run();
    rev = await nextRev(rev);
    const homeWithFail = await expectParityWithDashboard(db, "alice", today);
    expect(homeWithFail.failedToday).toBe(1);

    // Reparse failed receipt to parsed -> bumps revision and clears failure count
    await db
      .prepare(
        `UPDATE inboundEmails SET parse = '{"status":"unrecognized"}' WHERE userId = 'alice' AND _id = 'fail-1'`,
      )
      .run();
    rev = await nextRev(rev);
    const homeAfterReparse = await expectParityWithDashboard(db, "alice", today);
    expect(homeAfterReparse.failedToday).toBe(0);

    // Grab receipt insert -> bumps revision
    await db
      .prepare(
        `INSERT INTO grabReceipts (userId, _id, emailId, bookingCode, kind, amountMinor, currency, "from", "to")
         VALUES ('alice', 'gr-1', 'fail-1', 'A-123', 'ride', 2500000, 'IDR', 'Home', 'Office')`,
      )
      .run();
    rev = await nextRev(rev);

    // Gmail disconnect -> bumps revision
    await db.prepare("DELETE FROM gmailConnections WHERE userId = 'alice'").run();
    await nextRev(rev);
  });

  test("reconcileHome atomically repairs corrupted projection for one Owner without affecting others", async () => {
    await seedTransaction(db, {
      userId: "alice",
      id: "a1",
      counterparty: "Cafe",
      amountMinor: 400_000,
      occurredAt: jakartaTs("2026-10-12T10:00:00"),
    });
    await seedTransaction(db, {
      userId: "alice",
      id: "a2",
      counterparty: "Own Bank",
      amountMinor: 700_000,
      occurredAt: jakartaTs("2026-10-12T11:00:00"),
    });
    await new Ledger(db, "alice").setPayeeGroup({ counterparty: "Own Bank", group: "own" });
    await seedTransaction(db, {
      userId: "bob",
      id: "b1",
      counterparty: "Bob Cafe",
      amountMinor: 900_000,
      occurredAt: jakartaTs("2026-10-12T10:00:00"),
    });

    const bobRevBefore = await readRevision(db, "bob");
    const aliceRevBefore = Number(await readRevision(db, "alice"));

    // Corrupt alice's projection directly
    await db.batch([
      db.prepare(
        "UPDATE ownerDailySpending SET spentMinor = 99999999, txCount = 99 WHERE userId = 'alice'",
      ),
      db.prepare(
        "INSERT INTO ownerDailySpending (userId, date, spentMinor, txCount, nonIncomingCount) VALUES ('alice', '2026-10-01', 12345, 3, 3)",
      ),
    ]);
    const corrupted = await readHome(db, "alice", "2026-10-12");
    expect(corrupted.spentMinor).not.toBe(400_000);

    // Reconcile alice
    const repaired = await reconcileHome(db, "alice");
    expect(repaired.days).toBe(1);
    expect(Number(repaired.revision)).toBe(aliceRevBefore + 1);
    expect(await readRevision(db, "bob")).toBe(bobRevBefore);

    const fixed = await expectParityWithDashboard(db, "alice", "2026-10-12");
    expect(fixed.spentMinor).toBe(400_000);
    expect(fixed.revision).toBe(repaired.revision);

    // Idempotent second call converges to exact same state
    const second = await reconcileHome(db, "alice");
    expect(second.days).toBe(1);
    expect(Number(second.revision)).toBe(Number(repaired.revision) + 1);
    const fixedAgain = await expectParityWithDashboard(db, "alice", "2026-10-12");
    expect(fixedAgain.spentMinor).toBe(400_000);
  });

  test("query plans use primary keys and indexes with zero full-table scans", async () => {
    const planDetails = async (sql: string, ...params: (string | number)[]) => {
      const { results } = await db
        .prepare(`EXPLAIN QUERY PLAN ${sql}`)
        .bind(...params)
        .all<{ detail: string }>();
      return results.map((row) => row.detail);
    };

    const plans = await Promise.all(
      homeQueries("alice", "2026-10-15").map(([sql, ...params]) => planDetails(sql, ...params)),
    );
    expect(plans[1].some((d) => d.includes("inboundEmails_received"))).toBe(true);
    expect(plans[2].some((d) => d.includes("SEARCH ownerDailySpending USING PRIMARY KEY"))).toBe(
      true,
    );
    expect(plans[3].filter((d) => d.includes("transactions_mcp_page"))).toHaveLength(3);
    expect(plans[4].some((d) => d.includes("transactions_transfer_check"))).toBe(true);
    expect(
      plans
        .flat()
        .filter((d) =>
          /^SCAN (transactions|ownerDailySpending|inboundEmails|payees|t|p|e)\b/.test(d),
        ),
    ).toEqual([]);
  });

  test("rejects invalid today date at boundary", async () => {
    await expect(readHome(db, "alice", "2026-02-30")).rejects.toThrow(/YYYY-MM-DD/);
    await expect(readHome(db, "alice", "not-a-date")).rejects.toThrow(/YYYY-MM-DD/);
  });

  test("empty month returns zero spent and still computes usualSpentMinor from prior months in one roundtrip", async () => {
    for (const date of ["2026-07-05", "2026-08-05", "2026-09-05"]) {
      await seedTransaction(db, {
        userId: "alice",
        id: `prior-${date}`,
        counterparty: "Shop",
        amountMinor: 200_000,
        occurredAt: jakartaTs(`${date}T10:00:00`),
      });
    }
    const home: HomeData = await expectParityWithDashboard(db, "alice", "2026-10-05");
    expect(home.spentMinor).toBe(0);
    expect(home.usualSpentMinor).toBe(200_000);
    expect(home.days).toEqual([]);
    expect(home.transactions).toEqual([]);
    expect(home.transfer).toBeNull();
  });

  test("GroupId type compatibility on returned transactions", async () => {
    const group: GroupId = "food";
    await seedTransaction(db, {
      userId: "alice",
      id: "g-1",
      counterparty: "Warung Test",
      amountMinor: 50_000,
      occurredAt: jakartaTs("2026-10-15T10:00:00"),
    });
    await new Ledger(db, "alice").setPayeeGroup({ counterparty: "Warung Test", group });
    const home = await readHome(db, "alice", "2026-10-15");
    expect(home.transactions[0]?.group).toBe("food");
  });

  test("quiet today returns latest 3 earlier active days of current month (6/3/3) and matches dashboard", async () => {
    for (const [date, count] of [
      ["2026-10-12", 8],
      ["2026-10-10", 4],
      ["2026-10-08", 4],
      ["2026-10-05", 2],
    ] as const) {
      for (let i = 0; i < count; i++) {
        await seedTransaction(db, {
          userId: "alice",
          id: `q-${date}-${i}`,
          counterparty: `Quiet Merchant ${i}`,
          amountMinor: 100_000,
          occurredAt: jakartaTs(`${date}T10:0${i}:00`),
        });
      }
    }
    const home = await expectParityWithDashboard(db, "alice", "2026-10-15");
    expect(home.days).toEqual([
      { date: "2026-10-12", spentMinor: 800_000, count: 8 },
      { date: "2026-10-10", spentMinor: 400_000, count: 4 },
      { date: "2026-10-08", spentMinor: 400_000, count: 4 },
    ]);
    expect(home.transactions).toHaveLength(12);
    expect(home.spentMinor).toBe(1_800_000);
  });

  test("Ledger.receive import and duplicate retry keep projection exact without double-counting", async () => {
    const ledger = new Ledger(db, "alice");
    const fixture = appleFixtures[0];
    const txDate = jakartaDate(fixture.transaction.occurredAt);
    await seedConnection(db, "alice", fixture.email.receivedAt - 86_400_000);
    const revBefore = Number(await readRevision(db, "alice"));
    const email = {
      ...fixture.email,
      gmailMessageId: "gm-apple-1",
    };
    const first = await ledger.receive(email, "conn-alice");
    expect(first).toEqual({ inserted: true, newTransaction: true });
    const revAfterFirst = Number(await readRevision(db, "alice"));
    expect(revAfterFirst).toBeGreaterThan(revBefore);

    // Retry same Gmail message id AND a second Gmail copy with the same reference
    const retry = await ledger.receive(email, "conn-alice");
    expect(retry).toEqual({ inserted: false, newTransaction: false });
    const copy = await ledger.receive({ ...email, gmailMessageId: "gm-apple-2" }, "conn-alice");
    expect(copy).toEqual({ inserted: true, newTransaction: false });

    const home = await expectParityWithDashboard(db, "alice", txDate);
    expect(home.days[0]?.count).toBe(1);
    expect(home.spentMinor).toBe(fixture.transaction.amountMinor);
  });

  test("benchmark merchant generator produces deterministic fictional payees including own accounts", () => {
    const merchants = buildFictionalMerchants(payeeKey);
    expect(merchants.ownNames.length).toBeGreaterThan(0);
    expect(merchants.savedPayees.some(([, group]) => group === "own")).toBe(true);
  });
});
