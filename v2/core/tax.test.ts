import { describe, expect, test } from "vitest";
import { dayStart } from "./calendar.ts";
import { minor, row } from "./fixtures.ts";
import { emptyTotals, totals } from "./flow.ts";
import type {
  Account,
  Category,
  LocalDate,
  TaxKind,
  Transaction,
  YearEndBalance,
} from "./model.ts";
import { taxYearSummary } from "./tax.ts";

const kind = (value: string) => value as TaxKind;
const at = (iso: string) => Date.parse(iso);
const idr = (amount: number) => ({ amount: minor(amount), currency: "IDR" });

const categories = new Map<string, Pick<Category, "kind" | "taxKind">>([
  ["salary", { kind: "income", taxKind: kind("employment") }],
  ["bonus", { kind: "income", taxKind: kind("employment") }],
  ["donation", { kind: "spending", taxKind: kind("deductible") }],
  ["food", { kind: "spending", taxKind: null }],
  ["moves", { kind: "internal", taxKind: null }],
]);
const payeeCategories = new Map<string, string | null>([
  ["BOSS", "salary"],
  ["CHARITY", "donation"],
  ["SHOP", "food"],
  ["MYBANK", "moves"],
  ["STRANGER", null],
]);
const accounts: Account[] = [
  { id: "a1", institutionText: "Fiction Bank", last4: "1234", label: "Main", archivedAt: null },
  { id: "a2", institutionText: "Fiction Wallet", last4: null, label: "Wallet", archivedAt: null },
];
const summarize = (
  rows: ReadonlyArray<Transaction>,
  over: { year?: number; zone?: "WIB" | "WITA" | "WIT"; balances?: YearEndBalance[] } = {},
) =>
  taxYearSummary({
    rows,
    categories,
    payeeCategories,
    accounts,
    balances: over.balances ?? [],
    year: over.year ?? 2026,
    zone: over.zone ?? "WIB",
  });
const lookup = { categories, payeeCategories };
const inYear = (id: string, payeeKey: string, amount: number, over: Partial<Transaction> = {}) =>
  row({
    id,
    payeeKey,
    occurredAt: at("2026-06-15T12:00:00+07:00"),
    money: idr(amount),
    ...over,
  });

describe("totals per tax kind", () => {
  const rows = [
    inYear("pay1", "BOSS", 10_000_000, { direction: "in" }),
    inYear("pay2", "BOSS", 11_000_000, {
      direction: "in",
      occurredAt: at("2026-07-15T12:00:00+07:00"),
    }),
    inYear("bonus", "STRANGER", 5_000_000, { direction: "in", categoryOverrideId: "bonus" }),
    inYear("gift", "CHARITY", 300_000),
    inYear("lunch", "SHOP", 50_000),
    inYear("move", "MYBANK", 2_000_000),
    inYear("unknown", "STRANGER", 70_000),
  ];

  test("each tax kind sums its categories' rows by flow's rules and lists the rows behind it", () => {
    const summary = summarize(rows);
    expect(summary.byTaxKind.map((entry) => entry.taxKind)).toEqual(["deductible", "employment"]);
    const employment = summary.byTaxKind.find((entry) => entry.taxKind === "employment")!;
    expect(employment.totals).toMatchObject({ income: 26_000_000, net: 26_000_000 });
    expect(employment.rowIds).toEqual(["bonus", "pay1", "pay2"]);
    const deductible = summary.byTaxKind.find((entry) => entry.taxKind === "deductible")!;
    expect(deductible.totals).toMatchObject({ spent: 300_000 });
    expect(deductible.rowIds).toEqual(["gift"]);
  });

  test("counted rows without a tax kind form one total, and uncategorized rows another", () => {
    const summary = summarize(rows);
    expect(summary.noTaxKind.totals).toMatchObject({ spent: 50_000, internal: 2_000_000 });
    expect(summary.noTaxKind.rowIds).toEqual(["lunch", "move"]);
    expect(summary.uncategorized.totals.uncategorized).toEqual({ count: 1, out: 70_000, in: 0 });
    expect(summary.uncategorized.rowIds).toEqual(["unknown"]);
  });

  test("the buckets add up to flow's totals for the year", () => {
    const summary = summarize(rows);
    const sum = [...summary.byTaxKind, summary.noTaxKind, summary.uncategorized].reduce(
      (acc, bucket) => acc + bucket.totals.net + bucket.totals.internal,
      0,
    );
    const whole = totals(rows, lookup);
    expect(sum).toBe(whole.net + whole.internal);
  });

  test("an empty year has no tax kinds and empty buckets", () => {
    const summary = summarize([]);
    expect(summary).toMatchObject({
      year: 2026,
      byTaxKind: [],
      noTaxKind: { totals: emptyTotals(), rowIds: [] },
      uncategorized: { totals: emptyTotals(), rowIds: [] },
      rates: [],
      pending: [],
      canLock: true,
    });
  });

  test("a deleted row and a pending row add to no total", () => {
    const summary = summarize([
      inYear("gone", "CHARITY", 300_000, { deletedAt: 1 }),
      inYear("wait", "CHARITY", 400_000, { status: "pending", pendingReason: "grounding" }),
    ]);
    expect(summary.byTaxKind).toEqual([]);
  });

  test("the rows are not changed", () => {
    const original = structuredClone(rows);
    summarize(rows);
    expect(rows).toEqual(original);
  });
});

describe("the year", () => {
  const newYear = (zone: "WIB" | "WITA" | "WIT") => dayStart("2026-01-01" as LocalDate, zone);

  test.each(["WIB", "WITA", "WIT"] as const)(
    "%s: local midnight on 1 January starts the year",
    (zone) => {
      const before = inYear("before", "CHARITY", 1, { occurredAt: newYear(zone) - 1 });
      const start = inYear("start", "CHARITY", 2, { occurredAt: newYear(zone) });
      const next = dayStart("2027-01-01" as LocalDate, zone);
      const last = inYear("last", "CHARITY", 4, { occurredAt: next - 1 });
      const after = inYear("after", "CHARITY", 8, { occurredAt: next });
      const rows = [before, start, last, after];
      expect(summarize(rows, { zone }).byTaxKind[0]?.rowIds).toEqual(["start", "last"]);
      expect(summarize(rows, { zone, year: 2025 }).byTaxKind[0]?.rowIds).toEqual(["before"]);
      expect(summarize(rows, { zone, year: 2027 }).byTaxKind[0]?.rowIds).toEqual(["after"]);
    },
  );

  test("the same instant is in different years for different zones", () => {
    const rows = [inYear("late", "CHARITY", 5, { occurredAt: at("2026-12-31T16:30:00Z") })];
    expect(summarize(rows, { zone: "WIB" }).byTaxKind).toHaveLength(1);
    expect(summarize(rows, { zone: "WITA", year: 2027 }).byTaxKind).toHaveLength(1);
    expect(summarize(rows, { zone: "WITA" }).byTaxKind).toEqual([]);
  });
});

describe("pending rows and locking", () => {
  test("a pending row in the year is listed and blocks locking", () => {
    const summary = summarize([
      inYear("ok", "CHARITY", 5),
      inYear("wait", "CHARITY", 5, { status: "pending", pendingReason: "fx" }),
    ]);
    expect(summary.pending).toEqual(["wait"]);
    expect(summary.canLock).toBe(false);
  });

  test("a pending row in another year or a deleted pending row does not block", () => {
    const summary = summarize([
      inYear("other", "CHARITY", 5, {
        status: "pending",
        pendingReason: "draft",
        occurredAt: at("2025-06-15T12:00:00+07:00"),
      }),
      inYear("dead", "CHARITY", 5, { status: "pending", pendingReason: "draft", deletedAt: 1 }),
    ]);
    expect(summary.pending).toEqual([]);
    expect(summary.canLock).toBe(true);
  });
});

describe("rates used", () => {
  const converted = (
    id: string,
    currency: string,
    rate: string,
    date: string,
    source: "statement" | "frankfurter" | "owner",
  ) =>
    inYear(id, "CHARITY", 100, {
      money: { amount: minor(1000), currency },
      idr: { amount: minor(15_000_000), rate, rateDate: date as LocalDate, rateSource: source },
    });

  test("each foreign row counted at a rupiah value lists its rate once, in order", () => {
    const summary = summarize([
      converted("u1", "USD", "16000", "2026-03-02", "frankfurter"),
      converted("u2", "USD", "16000", "2026-03-02", "frankfurter"),
      converted("s1", "SGD", "12000", "2026-02-01", "statement"),
      converted("u3", "USD", "15900", "2026-03-01", "owner"),
    ]);
    expect(summary.rates).toEqual([
      { currency: "SGD", date: "2026-02-01", rate: "12000", source: "statement" },
      { currency: "USD", date: "2026-03-01", rate: "15900", source: "owner" },
      { currency: "USD", date: "2026-03-02", rate: "16000", source: "frankfurter" },
    ]);
    expect(summary.byTaxKind[0]?.totals.spent).toBe(60_000_000);
  });

  test("a rate of a row outside the year, or one that counts nothing, is not listed", () => {
    const summary = summarize([
      {
        ...converted("old", "USD", "1", "2025-01-01", "owner"),
        occurredAt: at("2025-06-01T12:00:00+07:00"),
      },
      { ...converted("dead", "USD", "2", "2026-01-01", "owner"), deletedAt: 1 },
      {
        ...converted("wait", "USD", "3", "2026-01-01", "owner"),
        status: "pending" as const,
        pendingReason: "fx" as const,
      },
    ]);
    expect(summary.rates).toEqual([]);
  });

  test("an IDR row lists no rate", () => {
    expect(summarize([inYear("a", "CHARITY", 5)]).rates).toEqual([]);
  });
});

describe("year-end balances", () => {
  test("each account shows its balance for the year, or none", () => {
    const summary = summarize([], {
      balances: [
        { accountId: "a1", year: 2026, amount: minor(5_000_000_000) },
        { accountId: "a1", year: 2025, amount: minor(1) },
        { accountId: "gone", year: 2026, amount: minor(7) },
      ],
    });
    expect(summary.balances).toEqual([
      { accountId: "a1", label: "Main", amount: 5_000_000_000 },
      { accountId: "a2", label: "Wallet", amount: null },
    ]);
  });
});
