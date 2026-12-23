import { Schema } from "effect";
import { describe, expect, test } from "vitest";
import { groups } from "../../domain/groups";
import { groupLabels } from "../../domain/reportText";
import { parseMoney } from "../core/money.ts";
import { defaultSettings } from "../core/commit.ts";
import { Settings } from "../core/model.ts";
import { MigrationError } from "./errors.ts";
import type { OwnerPlan } from "./plan.ts";
import { ownerIds, ownerRows, planOwner } from "./plan.ts";
import {
  ALICE,
  ASOF,
  BOB,
  batch,
  draft,
  dumpOf,
  email,
  gmailConnection,
  grabReceipt,
  grant,
  guess,
  ingestion,
  merge,
  parsedTo,
  payee,
  payment,
  planFor,
  rules,
  tx,
  wib,
  type World,
} from "./testing.ts";

const txn = (plan: OwnerPlan, id: string) => plan.transactions.find((row) => row.id === id)!;
const source = (plan: OwnerPlan, id: string) => plan.sources.find((row) => row.id === id)!;
const payeeRow = (plan: OwnerPlan, key: string) => plan.payees.find((row) => row.key === key);

function ruleOf(world: World) {
  try {
    planFor(world);
  } catch (error) {
    if (error instanceof MigrationError) return error.rule;
    throw error;
  }
  return null;
}

describe("categories", () => {
  test("each Owner gets every V1 Group with its Indonesian label, and income", () => {
    const { categories } = planFor(payment("t1"));
    expect(categories.map(({ id }) => id)).toEqual([...groups.map(({ id }) => id), "income"]);
    for (const group of groups)
      expect(categories.find(({ id }) => id === group.id)).toEqual({
        id: group.id,
        label: groupLabels[group.id],
        kind: group.id === "own" ? "internal" : "spending",
        taxKind: null,
        inRepeatingPayments: group.repeats,
        archivedAt: null,
      });
    expect(categories.at(-1)).toEqual({
      id: "income",
      label: "Pemasukan",
      kind: "income",
      taxKind: null,
      inRepeatingPayments: true,
      archivedAt: null,
    });
  });
});

describe("transactions", () => {
  test("a debit keeps its id, amount, date and names, and takes its Payee's category", () => {
    const plan = planFor(
      merge(payment("t1", { reference: "REF-1", bankTransfer: 1 }), {
        payees: [payee("WARUNG REKAAN", "food")],
      }),
    );
    expect(txn(plan, "t1")).toEqual({
      id: "t1",
      sourceId: "e-t1",
      itemIndex: 0,
      alsoSourceIds: [],
      status: "posted",
      pendingReason: null,
      occurredAt: wib("2026-06-10T12:00:00"),
      money: { amount: 2_500_000, currency: "IDR" },
      idr: null,
      direction: "out",
      payeeKey: "WARUNG REKAAN",
      counterparty: "Warung Rekaan",
      accountId: null,
      categoryOverrideId: null,
      reference: "REF-1",
      bankTransfer: true,
      note: null,
      deletedAt: null,
    });
    expect(payeeRow(plan, "WARUNG REKAAN")).toEqual({
      key: "WARUNG REKAAN",
      categoryId: "food",
      suggestedCategoryId: null,
    });
  });

  test("a refund with a Group is money in under the Payee's spending category", () => {
    const plan = planFor(
      merge(payment("t1", { direction: "credit" }), { payees: [payee("WARUNG REKAAN", "food")] }),
    );
    expect(txn(plan, "t1")).toMatchObject({ direction: "in", categoryOverrideId: null });
  });

  test("a refund without a Group stays uncategorized", () => {
    const plan = planFor(payment("t1", { direction: "credit", counterparty: "Rupa Rekaan" }));
    expect(txn(plan, "t1")).toMatchObject({ direction: "in", categoryOverrideId: null });
    expect(plan.payees).toEqual([]);
  });

  test.each([
    ["received money", { direction: "credit", receivedMoney: 1 }],
    ["a BCA cash deposit", { direction: "credit", parserId: "bca-cash" }],
  ])("%s takes the income category", (_name, over) => {
    const plan = planFor(payment("t1", over));
    expect(txn(plan, "t1").categoryOverrideId).toBe("income");
  });

  test("money in under My accounts stays internal", () => {
    const plan = planFor(
      merge(payment("t1", { direction: "credit", receivedMoney: 1 }), {
        payees: [payee("WARUNG REKAAN", "own")],
      }),
    );
    expect(txn(plan, "t1").categoryOverrideId).toBeNull();
    expect(payeeRow(plan, "WARUNG REKAAN")?.categoryId).toBe("own");
  });

  test("a Payee with incoming and spending rows overrides only the incoming one", () => {
    const plan = planFor(
      merge(
        payment("t1"),
        payment("t2", { direction: "credit", receivedMoney: 1 }),
        { payees: [payee("WARUNG REKAAN", "people")] },
      ),
    );
    expect([txn(plan, "t1").categoryOverrideId, txn(plan, "t2").categoryOverrideId]).toEqual([
      null,
      "income",
    ]);
    expect(payeeRow(plan, "WARUNG REKAAN")?.categoryId).toBe("people");
  });

  test("a foreign row waits for its rate", () => {
    const plan = planFor(payment("t1", { currency: "USD", amountMinor: 1_250 }));
    expect(txn(plan, "t1")).toMatchObject({
      status: "pending",
      pendingReason: "fx",
      money: { amount: 1_250, currency: "USD" },
      idr: null,
    });
  });

  test("V1 counts yen in hundredths and V2 in whole yen", () => {
    const plan = planFor(payment("t1", { currency: "JPY", amountMinor: 150_000 }));
    expect(txn(plan, "t1").money).toEqual({ amount: 1_500, currency: "JPY" });
    expect(source(plan, "e-t1").extraction?.items[0]?.amountText).toBe("JPY 1.500");
  });

  test.each([
    [150, 1_500, "KWD 1.500"],
    [123_456, 1_234_560, "KWD 1,234.560"],
    [7, 70, "KWD 0.070"],
  ])("V1's %i hundredths of a dinar are %i thousandths", (amountMinor, amount, text) => {
    const plan = planFor(payment("t1", { currency: "KWD", amountMinor }));
    expect(txn(plan, "t1").money).toEqual({ amount, currency: "KWD" });
    expect(source(plan, "e-t1").extraction?.items[0]?.amountText).toBe(text);
    expect(parseMoney(text)).toEqual({ amount, currency: "KWD" });
  });

  test("a yen amount with a fraction stops the run", () => {
    expect(ruleOf(payment("t1", { currency: "JPY", amountMinor: 150_050 }))).toBe(
      "money.fraction",
    );
  });

  test("a Grab ride and its tip carry V1's trip labels", () => {
    const plan = planFor({
      inboundEmails: [
        email({ _id: "c1", parse: parsedTo("t1") }),
        email({ _id: "c2", parse: parsedTo("t2") }),
        email({ _id: "g1", parse: JSON.stringify({ status: "grabReceipt", grabReceiptId: "r1" }) }),
        email({ _id: "g2", parse: JSON.stringify({ status: "grabReceipt", grabReceiptId: "r2" }) }),
      ],
      transactions: [
        tx({ _id: "t1", emailId: "c1", counterparty: "GRAB* A-REKAAN1", amountMinor: 1_800_000 }),
        tx({ _id: "t2", emailId: "c2", counterparty: "GRAB* A-REKAAN1", amountMinor: 500_000 }),
      ],
      grabReceipts: [
        grabReceipt({ _id: "r1", emailId: "g1" }),
        grabReceipt({
          _id: "r2",
          emailId: "g2",
          kind: "tip",
          amountMinor: 500_000,
          from: "Jalan Cerita 1, Kota Dongeng",
          to: "Jalan Cerita 2, Kota Dongeng",
        }),
      ],
    });
    expect(txn(plan, "t1")).toMatchObject({
      payeeKey: "GRAB",
      note: "Gerbang Utara → Rumah Dongeng",
    });
    expect(txn(plan, "t2").note).toBe("Tip · Gerbang Utara → Rumah Dongeng");
    expect(source(plan, "g2")).toMatchObject({
      extraction: {
        model: "parser:grab-receipt",
        items: [
          {
            amountText: "IDR 5.000,00",
            referenceText: "A-REKAAN1",
            parties: [
              { text: "Jalan Cerita 1, Kota Dongeng", role: "other" },
              { text: "Jalan Cerita 2, Kota Dongeng", role: "other" },
            ],
          },
        ],
      },
    });
  });

  test("two transactions from one source are numbered in the order V1 made them", () => {
    const plan = planFor({
      inboundEmails: [email({ _id: "e1", parse: parsedTo("tb") })],
      transactions: [
        tx({ _id: "ta", _creationTime: 9 }),
        tx({ _id: "tb", _creationTime: 3 }),
      ],
    });
    expect([txn(plan, "tb").itemIndex, txn(plan, "ta").itemIndex]).toEqual([0, 1]);
    expect(source(plan, "e1").extraction?.items).toHaveLength(2);
  });
});

describe("emails", () => {
  test("a parsed email keeps its mail facts and an extraction of V1's values", () => {
    const plan = planFor(payment("t1", { reference: "REF-1" }));
    expect(source(plan, "e-t1")).toEqual({
      id: "e-t1",
      createdAt: 1,
      source: {
        kind: "gmail",
        mailbox: "kotak@contoh.test",
        messageId: "message-e-t1",
        from: "kabar@bank.contoh.test",
        subject: "Bukti transaksi",
        receivedAt: wib("2026-06-10T12:00:00"),
      },
      extraction: {
        model: "parser:bca",
        promptVersion: "v1",
        extractedAt: 1,
        items: [
          {
            amountText: "IDR 25.000,00",
            feeText: null,
            totalText: null,
            statedIdrText: null,
            dateText: null,
            timeText: null,
            direction: "out",
            parties: [{ text: "Warung Rekaan", role: "payee" }],
            accountText: null,
            referenceText: "REF-1",
            bankTransfer: false,
            suggestedCategoryId: null,
            categorySure: false,
            itemText: null,
            note: null,
          },
        ],
      },
    });
  });

  test("two emails that share a reference stay two sources of one transaction", () => {
    const plan = planFor({
      inboundEmails: [
        email({ _id: "e1", parse: parsedTo("t1") }),
        email({ _id: "e2", parse: parsedTo("t1") }),
      ],
      transactions: [tx({ _id: "t1", emailId: "e1", reference: "REF-1" })],
    });
    expect(plan.transactions.map(({ id, sourceId }) => [id, sourceId])).toEqual([["t1", "e1"]]);
    expect(plan.sources.map(({ id, extraction }) => [id, extraction?.items.length])).toEqual([
      ["e1", 1],
      ["e2", 1],
    ]);
  });

  test("an unrecognized email has no items and a failed one no extraction", () => {
    const plan = planFor({
      inboundEmails: [
        email({ _id: "e1" }),
        email({ _id: "e2", parse: JSON.stringify({ status: "failed", reason: "Rusak." }) }),
      ],
    });
    expect(source(plan, "e1").extraction?.items).toEqual([]);
    expect(source(plan, "e2").extraction).toBeNull();
  });
});

describe("Payee categories", () => {
  test("a confident guess becomes the category and an unsure one the suggestion", () => {
    const plan = planFor(
      merge(
        payment("t1", { counterparty: "Cahaya Rekaan" }),
        payment("t2", { counterparty: "Pelita Rekaan" }),
        {
          payeeAiGroups: [
            guess("CAHAYA REKAAN", { group: "shopping", suggestion: "shopping" }),
            guess("PELITA REKAAN", { suggestion: "health" }),
          ],
        },
      ),
    );
    expect(plan.payees).toEqual([
      { key: "CAHAYA REKAAN", categoryId: "shopping", suggestedCategoryId: null },
      { key: "PELITA REKAAN", categoryId: null, suggestedCategoryId: "health" },
    ]);
  });

  test("a keyword match becomes the category, on a deleted transaction's Payee too", () => {
    const plan = planFor(
      payment("t1", { counterparty: "Kopi Rekaan", deletedAt: 5, deletedBy: "owner" }),
    );
    expect(plan.payees).toEqual([
      { key: "KOPI REKAAN", categoryId: "food", suggestedCategoryId: null },
    ]);
  });

  test("a V1 Payee with no transaction is kept", () => {
    const plan = planFor({ payees: [payee("SIMPANAN REKAAN", "rent")] });
    expect(plan.payees).toEqual([
      { key: "SIMPANAN REKAAN", categoryId: "rent", suggestedCategoryId: null },
    ]);
  });
});

describe("ingestion sources", () => {
  const committed = (kind: string, consentId: string | null): World => ({
    mcpGrants: [grant()],
    ingestionSources: [
      ingestion({ kind, consentId, status: "committed", transactionId: "t1" }),
    ],
    transactions: [tx({ _id: "t1", sourceId: "i1", parserId: `ingest:${kind}` })],
  });

  test.each([
    ["voice", "consent-1", { kind: "upload", media: "audio", consentId: "consent-1" }],
    ["receipt_image", "consent-1", { kind: "upload", media: "image", consentId: "consent-1" }],
    ["import", "consent-1", { kind: "csv", consentId: "consent-1" }],
    [
      "manual",
      "consent-1",
      { kind: "manual", actor: { kind: "agent", consentId: "consent-1" } },
    ],
    ["manual", null, { kind: "manual", actor: { kind: "owner" } }],
  ])("%s with consent %s", (kind, consentId, expected) => {
    expect(source(planFor(committed(kind, consentId)), "i1").source).toEqual(expected);
  });

  test.each(["voice", "receipt_image", "import"])("%s without a consent stops the run", (kind) => {
    expect(ruleOf(committed(kind, null))).toBe("ingestion.consent.missing");
  });

  test("an open draft becomes a pending draft transaction", () => {
    const plan = planFor({
      ingestionSources: [
        ingestion({ extraction: draft({ notes: "Titipan", reference: "REF-9" }) }),
      ],
    });
    expect(plan.transactions).toEqual([
      {
        id: "i1",
        sourceId: "i1",
        itemIndex: 0,
        alsoSourceIds: [],
        status: "pending",
        pendingReason: "draft",
        occurredAt: wib("2026-06-11T12:00:00"),
        money: { amount: 1_000_000, currency: "IDR" },
        idr: null,
        direction: "out",
        payeeKey: "TOKO KHAYALAN",
        counterparty: "Toko Khayalan",
        accountId: null,
        categoryOverrideId: null,
        reference: "REF-9",
        bankTransfer: false,
        note: "Titipan",
        deletedAt: null,
      },
    ]);
  });

  test("a draft that repeats a saved reference keeps it", () => {
    const plan = planFor(
      merge(payment("t1", { reference: "REF-1" }), {
        ingestionSources: [ingestion({ extraction: draft({ reference: "REF-1" }) })],
      }),
    );
    expect(txn(plan, "i1").reference).toBe("REF-1");
    expect(source(plan, "i1").extraction?.items[0]?.referenceText).toBe("REF-1");
  });

  test.each([
    ["rejected", { status: "rejected" }],
    ["expired", { expiresAt: ASOF }],
  ])("a %s draft keeps only its source", (_name, over) => {
    const plan = planFor({ ingestionSources: [ingestion(over)] });
    expect(plan.transactions).toEqual([]);
    expect(plan.sources.map(({ id }) => id)).toEqual(["i1"]);
  });
});

describe("history", () => {
  const deletedAt = wib("2026-09-01T00:00:00");

  test.each([
    ["owner", null, { kind: "owner" }],
    ["mcp", "consent-1", { kind: "agent", consentId: "consent-1" }],
  ])("a delete by %s is a change from the live row to the deleted one", (by, consent, actor) => {
    const plan = planFor(
      payment("t1", { deletedAt, deletedBy: by, deletedConsentId: consent }),
    );
    expect(txn(plan, "t1").deletedAt).toBe(deletedAt);
    expect(plan.changes).toEqual([
      {
        id: 1,
        actor,
        at: deletedAt,
        undoes: null,
        entries: [
          {
            entity: "transaction",
            before: { ...txn(plan, "t1"), deletedAt: null },
            after: txn(plan, "t1"),
          },
        ],
      },
    ]);
  });

  test("an MCP delete without a consent stops the run", () => {
    expect(ruleOf(payment("t1", { deletedAt, deletedBy: "mcp" }))).toBe(
      "transaction.deletedBy.consent",
    );
  });

  test("rule revisions that move the Alert amount become settings changes", () => {
    const plan = planFor({
      ownerSpendingRules: [rules(1, 250_000), rules(2, 500_000), rules(3, 500_000)],
    });
    const at = (transferCheckMinIdr: number) => ({ ...defaultSettings, transferCheckMinIdr });
    expect(plan.settings).toEqual(at(50_000_000));
    expect(plan.changes.map(({ entries }) => entries)).toEqual([
      [{ entity: "settings", before: at(25_000_000), after: at(50_000_000) }],
    ]);
  });

  test("each V1 Gmail source becomes what it let in, and receipts drops", () => {
    const connected = (sources: string) =>
      planFor({ gmailConnections: [gmailConnection(ALICE, { sources })] }).settings?.senders;
    expect(connected('["bca","klikbca","grab","apple","receipts"]')).toEqual([
      { kind: "domain", domain: "bca.co.id" },
      { kind: "domain", domain: "klikbca.com" },
      { kind: "domain", domain: "grab.com" },
      { kind: "forwarded", subject: "Fwd: Your receipt from Apple." },
      { kind: "forwarded", subject: "Fwd: Your invoice from Apple." },
    ]);
    expect(connected('["receipts"]')).toEqual([]);
    const all = planFor({
      gmailConnections: [
        gmailConnection(ALICE, { sources: '["bca","klikbca","grab","apple","receipts"]' }),
      ],
    }).settings;
    expect(Schema.is(Settings)(all)).toBe(true);
    expect(planFor({}).settings).toBeNull();
    expect(() => connected('["paypal"]')).toThrow("gmail.source.unknown");
  });

  test("batches, deletions and rules are numbered in time order", () => {
    const plan = planFor(
      merge(
        payment("t1", { deletedAt: wib("2026-08-15T00:00:00"), deletedBy: "owner" }),
        {
          payees: [payee("WARUNG REKAAN", "bills")],
          groupChangeBatches: [
            batch("b1", 1, [{ payeeKey: "WARUNG REKAAN", from: null, to: "bills" }]),
          ],
          ownerSpendingRules: [rules(1, 500_000, { createdAt: wib("2026-09-01T00:00:00") })],
        },
      ),
    );
    expect(plan.changes.map(({ id, entries }) => [id, entries[0]!.entity])).toEqual([
      [1, "payee"],
      [2, "transaction"],
      [3, "settings"],
    ]);
  });

  test("saving the Group V1 already showed records nothing", () => {
    const plan = planFor(
      merge(payment("t1", { counterparty: "Kopi Rekaan" }), {
        payees: [payee("KOPI REKAAN", "food")],
        groupChangeBatches: [
          batch("b1", 1, [{ payeeKey: "KOPI REKAAN", from: null, to: "food" }]),
        ],
      }),
    );
    expect(plan.changes).toEqual([]);
  });

  test("a batch that was never applied leaves no trace", () => {
    const plan = planFor(
      merge(payment("t1"), {
        groupChangeBatches: [
          batch("b1", 1, [{ payeeKey: "WARUNG REKAAN", from: null, to: "bills" }], {
            status: "pending",
            appliedVersion: null,
          }),
        ],
      }),
    );
    expect(plan.changes).toEqual([]);
  });

  test("a category moved outside a batch ends in a migration change", () => {
    const plan = planFor(
      merge(payment("t1", { counterparty: "Bintang Rekaan" }), {
        payees: [payee("BINTANG REKAAN", "bills")],
        groupChangeBatches: [
          batch("b1", 1, [{ payeeKey: "BINTANG REKAAN", from: null, to: "rent" }]),
        ],
      }),
    );
    const blank = { key: "BINTANG REKAAN", categoryId: null, suggestedCategoryId: null };
    expect(plan.changes.map(({ actor, entries }) => ({ actor, entries }))).toEqual([
      {
        actor: { kind: "owner" },
        entries: [{ entity: "payee", before: blank, after: { ...blank, categoryId: "rent" } }],
      },
      {
        actor: { kind: "system", job: "migration" },
        entries: [
          {
            entity: "payee",
            before: { ...blank, categoryId: "rent" },
            after: { ...blank, categoryId: "bills" },
          },
        ],
      },
    ]);
  });

  test("unassigning returns to what V1 shows without a saved Group", () => {
    const plan = planFor(
      merge(payment("t1", { counterparty: "Kopi Rekaan" }), {
        groupChangeBatches: [
          batch("b1", 1, [{ payeeKey: "KOPI REKAAN", from: null, to: "bills" }]),
          batch("b2", 2, [{ payeeKey: "KOPI REKAAN", from: "bills", to: null }]),
        ],
      }),
    );
    const keyword = { key: "KOPI REKAAN", categoryId: "food", suggestedCategoryId: null };
    const saved = { ...keyword, categoryId: "bills" };
    expect(plan.changes.map(({ entries }) => entries)).toEqual([
      [{ entity: "payee", before: keyword, after: saved }],
      [{ entity: "payee", before: saved, after: keyword }],
    ]);
  });
});

describe("repeating ends", () => {
  const monthly = (month: number) =>
    payment(`t${month}`, {
      counterparty: "Netflix Rekaan",
      occurredAt: wib(`2026-0${month}-05T10:00:00`),
      amountMinor: 15_900_000 + month * 100,
    });

  test("an end takes the amount of the series V2 finds up to that payment", () => {
    const lastPaidAt = wib("2026-05-05T10:00:00");
    const plan = planFor(
      merge(monthly(3), monthly(4), monthly(5), monthly(6), {
        repeatingPaymentEnds: [
          { userId: ALICE, name: "NETFLIX REKAAN", currency: "IDR", lastPaidAt },
        ],
      }),
    );
    expect(plan.dismissals).toEqual([
      {
        payeeKey: "NETFLIX REKAAN",
        currency: "IDR",
        direction: "out",
        amount: 15_900_400,
        endedAt: lastPaidAt,
      },
    ]);
  });

  test("with too few payments for a series, the end takes the last payment's amount", () => {
    const lastPaidAt = wib("2026-04-05T10:00:00");
    const plan = planFor(
      merge(monthly(3), monthly(4), {
        repeatingPaymentEnds: [
          { userId: ALICE, name: "NETFLIX REKAAN", currency: "IDR", lastPaidAt },
        ],
      }),
    );
    expect(plan.dismissals.map(({ amount }) => amount)).toEqual([15_900_400]);
  });

  test("an end with no payment behind it stops the run", () => {
    expect(
      ruleOf({
        repeatingPaymentEnds: [{ userId: ALICE, name: "HILANG", currency: "IDR", lastPaidAt: 1 }],
      }),
    ).toBe("repeatingEnd.payment.missing");
  });
});

describe("Owners", () => {
  test("two Owners can share every id and stay apart", () => {
    const dump = dumpOf(
      merge(payment("t1"), payment("t1", { userId: BOB, counterparty: "Kedai Fiksi" }), {
        payees: [payee("WARUNG REKAAN", "food"), payee("KEDAI FIKSI", "bills", BOB)],
      }),
    );
    expect(ownerIds(dump)).toEqual([ALICE, BOB]);
    const [alice, bob] = ownerIds(dump).map((owner) => planOwner(ownerRows(dump, owner)));
    expect(alice!.transactions.map(({ id, payeeKey }) => [id, payeeKey])).toEqual([
      ["t1", "WARUNG REKAAN"],
    ]);
    expect(bob!.transactions.map(({ id, payeeKey }) => [id, payeeKey])).toEqual([
      ["t1", "KEDAI FIKSI"],
    ]);
    expect(bob!.payees.map(({ key }) => key)).toEqual(["KEDAI FIKSI"]);
  });

  test("Gmail connections move only when the dump holds their tokens", () => {
    const world = { gmailConnections: [gmailConnection()] };
    expect(planFor(world, ALICE, true).gmailConnections).toHaveLength(1);
    const { tokens: _tokens, ...bare } = gmailConnection();
    expect(planFor({ gmailConnections: [bare] }, ALICE, false).gmailConnections).toBeNull();
  });
});

describe("what the migration refuses to guess", () => {
  test.each<[string, World]>([
    ["transaction.payeeKey.mismatch", payment("t1", { payeeKey: "LAIN" })],
    ["transaction.source.missing", { transactions: [tx()] }],
    ["transaction.source.status", { inboundEmails: [email()], transactions: [tx()] }],
    ["email.transaction.missing", { inboundEmails: [email({ parse: parsedTo("gone") })] }],
    ["grabReceipt.orphan", { inboundEmails: [email()], grabReceipts: [grabReceipt({ emailId: "e1" })] }],
    [
      "email.grabReceipt.missing",
      {
        inboundEmails: [
          email({ parse: JSON.stringify({ status: "grabReceipt", grabReceiptId: "gone" }) }),
        ],
      },
    ],
    ["group.unknown", { payees: [payee("X", "keluarga")] }],
    [
      "group.unknown",
      {
        groupChangeBatches: [batch("b1", 1, [{ payeeKey: "X", from: null, to: "keluarga" }])],
      },
    ],
    [
      "ingestion.committed.transaction",
      { ingestionSources: [ingestion({ status: "committed", transactionId: "gone" })] },
    ],
    [
      "source.id.collision",
      { inboundEmails: [email({ _id: "i1" })], ingestionSources: [ingestion()] },
    ],
  ])("%s", (rule, world) => {
    expect(ruleOf(world)).toBe(rule);
  });

  test("a column or JSON field the schema does not name stops the read", () => {
    expect(() => dumpOf({ payees: [{ ...payee("X", "food"), colour: "red" }] })).toThrow(
      /v1\.decode\.payees/,
    );
    expect(() =>
      dumpOf({ ingestionSources: [ingestion({ extraction: draft({ tip: 1 }) })] }),
    ).toThrow(/v1\.decode\.ingestionSources/);
  });
});
