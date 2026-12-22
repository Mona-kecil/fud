import { describe, expect, test } from "vitest";
import { defaultSettings, type Edit } from "../core/commit.ts";
import { category, row } from "../core/fixtures.ts";
import { Minor, type Account, type Payee, type Transaction } from "../core/model.ts";
import { AiUnreadable, type Rate } from "../core/services.ts";
import { lastFour, lookupsFor, planRecord, readItems, type Ledger, type Reading } from "./plan.ts";
import { item, mail, reading, wib, written } from "./testing.ts";

const noon = wib("2026-06-10T12:00:00");
const source = mail("m", "alerts@bca.co.id", noon);
const food = category("food", "spending");
const salary = category("salary", "income");
const own = category("own", "internal");

const account = (id: string, last4: string | null, archivedAt: number | null = null): Account => ({
  id,
  institutionText: "Fiction Bank",
  last4,
  label: id,
  archivedAt,
});

type Stored = {
  rows?: ReadonlyArray<Transaction>;
  payees?: ReadonlyArray<Payee>;
  accounts?: ReadonlyArray<Account>;
  locked?: ReadonlyArray<number>;
};

const ledger = ({ rows = [], payees = [], accounts = [], locked = [] }: Stored = {}): Ledger => ({
  basis: {
    head: 0,
    settings: defaultSettings,
    categories: [food, salary, own],
    accounts,
    taxYears: locked.map((year) => ({ year, lockedAt: 1 })),
  },
  nearby: { rows, payees },
  sources: rows.map((entry) => ({
    id: entry.sourceId,
    source: mail(entry.sourceId, "receipts@merchant.test", noon),
    extraction: null,
    createdAt: 0,
  })),
});

const plan = (read: Reading, stored: Stored = {}, rates: ReadonlyMap<string, Rate> = new Map()) =>
  planRecord({
    sourceId: "new",
    source,
    reading: read,
    ledger: ledger(stored),
    rates,
    transactionId: (index) => `t${index}`,
    now: 5,
  });

const made = (edits: ReadonlyArray<Edit>) =>
  edits.flatMap((edit) => (edit.op === "create" && edit.entity === "transaction" ? [edit.row] : []));
const sets = (edits: ReadonlyArray<Edit>, entity: "transaction" | "payee") =>
  edits.flatMap((edit) => (edit.op === "set" && edit.entity === entity ? [edit.set] : []));

const at = written(noon);

describe("a source", () => {
  test("lands alone, with no extraction, when the mail cannot be read", () => {
    expect(plan(new AiUnreadable({ reason: "refused" }))).toEqual([
      { op: "create", entity: "source", row: { id: "new", source, extraction: null, createdAt: 5 } },
    ]);
  });

  test.each([
    ["an amount nobody can parse", item({ amountText: "banyak" })],
    ["a date nobody can parse", item({ dateText: "kapan-kapan" })],
    ["nobody named", item({ name: null })],
    ["a date in a locked year", item(written(wib("2025-12-31T23:59:00")))],
  ])("keeps its extraction and makes no row for %s", (_, only) => {
    const read = reading([only]);
    expect(plan(read, { locked: [2025] })).toMatchObject([
      { entity: "source", row: { extraction: read.extraction } },
    ]);
  });
});

describe("a new row", () => {
  test("posts what the mail says", () => {
    const only = item({
      ...at,
      feeText: "IDR 2,500.00",
      accountText: "****1234",
      referenceText: "INV-000001",
      note: "makan siang",
      bankTransfer: true,
    });
    expect(made(plan(reading([only]), { accounts: [account("a", "1234")] }))).toEqual([
      row({
        id: "t0",
        sourceId: "new",
        occurredAt: noon,
        money: { amount: Minor.make(2_750_000), currency: "IDR" },
        payeeKey: "REKAAN",
        counterparty: "Rekaan",
        accountId: "a",
        reference: "INV-000001",
        bankTransfer: true,
        note: "makan siang",
      }),
    ]);
  });

  test("waits on grounding when a figure is not in the mail", () => {
    const read = reading([item(at)], ["IDR 25,000.00"]);
    expect(made(plan(read))).toMatchObject([{ status: "pending", pendingReason: "grounding" }]);
    expect(sets(plan(read), "payee")).toEqual([]);
  });

  test("an ungrounded item joins no row, however well it fits", () => {
    const rows = [row({ occurredAt: noon, counterparty: "Rekaan", money: money(2_500_000) })];
    const edits = plan(reading([item(at)], ["IDR 25,000.00"]), { rows });
    expect(sets(edits, "transaction")).toEqual([]);
    expect(made(edits)).toMatchObject([{ pendingReason: "grounding" }]);
  });

  test("keeps a reference another row holds", () => {
    const rows = [row({ reference: "530000000001", occurredAt: noon - 30 * 86_400_000 })];
    const only = item({ ...at, referenceText: "530000000001" });
    expect(made(plan(reading([only]), { rows }))).toMatchObject([
      { status: "posted", reference: "530000000001" },
    ]);
  });

  test("keeps a note the mail prints, a ride's two lines included", () => {
    const note = "Jalan Rekaan -> Jalan Khayalan";
    expect(made(plan(reading([item({ ...at, note })])))[0]?.note).toBe(note);
  });

  test("drops a note the mail does not print, and posts", () => {
    const only = item({ ...at, note: "Jalan Rekaan -> Jalan Khayalan", itemText: "Ojek" });
    expect(made(plan(reading([only], ["Jalan Khayalan"])))).toMatchObject([
      { status: "posted", note: "Ojek" },
    ]);
  });
});

const money = (amount: number, currency = "IDR") => ({ amount: Minor.make(amount), currency });

describe("foreign money", () => {
  const dollars = { ...at, amountText: "USD 10.00" };
  const quoted = new Map([["USD 2026-06-10", { rate: "16000.5", date: "2026-06-09" as never }]]);

  test("takes the market rate and the day it is for", () => {
    expect(made(plan(reading([item(dollars)]), {}, quoted))).toMatchObject([
      {
        status: "posted",
        idr: {
          amount: 16_000_500,
          rate: "16000.5",
          rateDate: "2026-06-09",
          rateSource: "frankfurter",
        },
      },
    ]);
  });

  test("takes the rupiah the mail states over the market", () => {
    const stated = item({ ...dollars, statedIdrText: "Rp 162.000" });
    expect(made(plan(reading([stated]), {}, quoted))).toMatchObject([
      {
        status: "posted",
        idr: { amount: 16_200_000, rate: "16200", rateDate: "2026-06-10", rateSource: "statement" },
      },
    ]);
    expect(lookupsFor(readItems(source, reading([stated]), defaultSettings)).rates).toEqual([]);
  });

  test("waits for a rate, or asks the Owner first", () => {
    expect(made(plan(reading([item(dollars)])))).toMatchObject([{ pendingReason: "fx" }]);
    const rows = [row({ counterparty: "Lain", occurredAt: noon, money: money(1_000, "USD") })];
    expect(made(plan(reading([item(dollars)]), { rows }))).toMatchObject([
      { pendingReason: "duplicate", idr: null },
    ]);
    expect(made(plan(reading([item(dollars)]), { rows }, quoted))).toMatchObject([
      { pendingReason: "duplicate", idr: { amount: 16_000_500 } },
    ]);
  });
});

describe("a second source", () => {
  const referenceText = "INV-000001";
  const held = (over: Partial<Transaction> = {}) => [
    row({
      counterparty: "Lain",
      occurredAt: noon,
      money: money(2_500_000),
      reference: referenceText,
      ...over,
    }),
  ];
  const receipt = item({ ...at, referenceText, itemText: "Kopi" });

  test("joins the row, fills an empty note and changes nothing else", () => {
    const edits = plan(reading([receipt]), { rows: held() });
    expect(made(edits)).toEqual([]);
    expect(sets(edits, "transaction")).toEqual([{ alsoSourceIds: ["new"], note: "Kopi" }]);
    expect(sets(edits, "payee")).toEqual([]);
  });

  test("never joins one row twice from one mail", () => {
    const edits = plan(reading([receipt, receipt]), { rows: held() });
    expect(sets(edits, "transaction")).toHaveLength(1);
    expect(made(edits)).toHaveLength(1);
  });

  test("items of one mail never match each other", () => {
    expect(made(plan(reading([receipt, receipt])))).toMatchObject([
      { status: "posted", reference: referenceText },
      { status: "posted", reference: referenceText },
    ]);
  });

  const newYear = wib("2026-01-01T00:10:00");
  const dated = (instant: number) => item({ ...written(instant), referenceText });

  test("joins a row in a locked year, which takes the mail alone", () => {
    const rows = held({ occurredAt: newYear - 1_200_000 });
    const noted = item({ ...written(newYear), referenceText, note: "Kopi" });
    const edits = plan(reading([noted]), { rows, locked: [2025] });
    expect(sets(edits, "transaction")).toEqual([{ alsoSourceIds: ["new"] }]);
    expect(made(edits)).toEqual([]);
  });

  test("dated in a locked year, still joins a row outside it", () => {
    const rows = held({ occurredAt: newYear });
    const edits = plan(reading([dated(newYear - 1_200_000)]), { rows, locked: [2025] });
    expect(sets(edits, "transaction")).toEqual([{ alsoSourceIds: ["new"] }]);
  });
});

describe("categories", () => {
  const picked = (
    suggestedCategoryId: string,
    categorySure: boolean,
    direction: "in" | "out" = "out",
    payees: Payee[] = [],
  ) =>
    sets(
      plan(reading([item({ ...at, suggestedCategoryId, categorySure, direction })]), { payees }),
      "payee",
    );

  test("a sure pick becomes the category, an unsure one the suggestion", () => {
    expect(picked("food", true)).toEqual([{ categoryId: "food", suggestedCategoryId: null }]);
    expect(picked("food", false)).toEqual([{ categoryId: null, suggestedCategoryId: "food" }]);
    expect(picked("salary", true, "in")).toEqual([
      { categoryId: "salary", suggestedCategoryId: null },
    ]);
  });

  test("a kind that does not fit the direction is only a suggestion", () => {
    expect(picked("food", true, "in")).toEqual([
      { categoryId: null, suggestedCategoryId: "food" },
    ]);
    expect(picked("salary", true, "out")).toEqual([
      { categoryId: null, suggestedCategoryId: "salary" },
    ]);
  });

  test("a payee keeps its category, and no pick is internal or unknown", () => {
    const kept = [{ key: "REKAAN", categoryId: "salary", suggestedCategoryId: null }];
    expect(picked("food", true, "out", kept)).toEqual([
      { categoryId: "salary", suggestedCategoryId: null },
    ]);
    for (const id of ["own", "none"])
      expect(picked(id, true)).toEqual([{ categoryId: null, suggestedCategoryId: null }]);
  });

  test("the first sure item decides for the rest of the mail", () => {
    const one = item({ ...at, suggestedCategoryId: "food", categorySure: true });
    const two = item({ ...at, suggestedCategoryId: "salary", categorySure: true });
    expect(sets(plan(reading([one, two])), "payee").at(-1)).toEqual({
      categoryId: "food",
      suggestedCategoryId: null,
    });
  });
});

describe("accounts", () => {
  test.each([
    ["**** 1234", "1234"],
    ["••••5678", "5678"],
    ["xxxx-xxxx-1234", "1234"],
    ["1234567 (Tahapan Xpresi)", "4567"],
    ["1234 ****", null],
    ["1234xxxx", null],
    ["*12", null],
    [null, null],
  ])("the last four of %j", (text, expected) => {
    expect(lastFour(text)).toBe(expected);
  });

  test("takes an account only when exactly one live one fits", () => {
    const taken = (accounts: Account[]) =>
      made(plan(reading([item({ ...at, accountText: "****1234" })]), { accounts }))[0]?.accountId;
    expect(taken([account("a", "1234"), account("old", "1234", 1)])).toBe("a");
    expect(taken([account("a", "1234"), account("b", "1234")])).toBeNull();
    expect(taken([account("a", "9999")])).toBeNull();
  });
});
