import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { expect } from "vitest";
import { dayStart } from "./calendar.ts";
import { minor, row } from "./fixtures.ts";
import { mergeTotals, totals } from "./flow.ts";
import type { Category, LocalDate, TaxKind, TimeZone, Transaction } from "./model.ts";
import { taxYearSummary } from "./tax.ts";

const kind = (value: string) => value as TaxKind;
const categories = new Map<string, Pick<Category, "kind" | "taxKind">>([
  ["c1", { kind: "income", taxKind: kind("k1") }],
  ["c2", { kind: "spending", taxKind: kind("k1") }],
  ["c3", { kind: "spending", taxKind: kind("k2") }],
  ["c4", { kind: "spending", taxKind: null }],
  ["c5", { kind: "internal", taxKind: kind("k2") }],
  ["c6", { kind: "internal", taxKind: null }],
]);
const payees = ["A", "B", "C", "D"] as const;
const zones = ["WIB", "WITA", "WIT"] as const;
const newYear = (year: number, zone: TimeZone) => dayStart(`${year}-01-01` as LocalDate, zone);

const rowSpec = gen.record({
  boundary: gen.constantFrom(2026, 2027),
  delta: gen.oneOf(gen.int({ min: -2, max: 2 }), gen.int({ min: -172_800_000, max: 172_800_000 })),
  direction: gen.constantFrom("out", "in"),
  amount: gen.int({ min: 1, max: 20 }),
  currency: gen.constantFrom("IDR", "IDR", "USD"),
  rate: gen.option(gen.int({ min: 1, max: 20 })),
  status: gen.constantFrom("posted", "posted", "pending"),
  deleted: gen.constantFrom(false, false, true),
  payee: gen.constantFrom(...payees),
  override: gen.constantFrom(null, null, "c1", "c2", "c3", "c4", "c5", "c6"),
});

const world = gen.record({
  zone: gen.constantFrom(...zones),
  rows: gen.array(rowSpec, { maxLength: 12 }),
  payeeCategory: gen.tuple(
    ...payees.map(() => gen.constantFrom(null, "c1", "c2", "c3", "c4", "c5", "c6")),
  ),
});

function build(input: {
  zone: TimeZone;
  rows: ReadonlyArray<{
    boundary: number;
    delta: number;
    direction: "out" | "in";
    amount: number;
    currency: string;
    rate: number | null;
    status: "posted" | "pending";
    deleted: boolean;
    payee: string;
    override: string | null;
  }>;
  payeeCategory: ReadonlyArray<string | null>;
}) {
  const rows: Transaction[] = input.rows.map((spec, index) =>
    row({
      id: `r${index}`,
      occurredAt: newYear(spec.boundary, input.zone) + spec.delta,
      direction: spec.direction,
      money: { amount: minor(spec.amount), currency: spec.currency },
      idr:
        spec.rate === null
          ? null
          : {
              amount: minor(spec.rate),
              rate: String(spec.rate),
              rateDate: "2026-01-01" as LocalDate,
              rateSource: "owner",
            },
      status: spec.status,
      pendingReason: spec.status === "pending" ? "fx" : null,
      deletedAt: spec.deleted ? 1 : null,
      payeeKey: spec.payee,
      categoryOverrideId: spec.override,
    }),
  );
  const payeeCategories = new Map(
    payees.map((payee, index) => [payee, input.payeeCategory[index] ?? null]),
  );
  return { rows, payeeCategories };
}

const summaryFor = (input: Parameters<typeof build>[0], year: number) => {
  const { rows, payeeCategories } = build(input);
  const summary = taxYearSummary({
    rows,
    categories,
    payeeCategories,
    accounts: [],
    balances: [],
    year,
    zone: input.zone,
  });
  return { rows, payeeCategories, summary };
};

const inYear = (entry: Transaction, year: number, zone: TimeZone) =>
  entry.occurredAt >= newYear(year, zone) && entry.occurredAt < newYear(year + 1, zone);

propTest(
  "tax: tax-kind, no-tax-kind and uncategorized totals equal flow's totals for the year",
  property(world, gen.constantFrom(2026, 2027), (input, year, cx) => {
    const { rows, payeeCategories, summary } = summaryFor(input, year);
    const expected = totals(
      rows.filter((entry) => inYear(entry, year, input.zone)),
      { categories, payeeCategories },
    );
    cx.collect(
      expected.spent +
        expected.refunds +
        expected.income +
        expected.incomeReversals +
        expected.internal +
        expected.uncategorized.count >
        0
        ? "counted"
        : "nothing counted",
    );
    const merged = mergeTotals(
      [...summary.byTaxKind, summary.noTaxKind, summary.uncategorized].map(
        (bucket) => bucket.totals,
      ),
    );
    expect(merged).toEqual(expected);
  }).cover("counted", 40),
);

propTest(
  "tax: an instant one millisecond before local new year is in the previous year and local new year is in the new one",
  property(gen.int({ min: 2024, max: 2028 }), gen.constantFrom(...zones), (year, zone) => {
    const before = row({ id: "before", payeeKey: "A", occurredAt: newYear(year, zone) - 1 });
    const start = row({ id: "start", payeeKey: "A", occurredAt: newYear(year, zone) });
    const payeeCategories = new Map<string, string | null>([["A", "c4"]]);
    const idsFor = (target: number) => {
      const summary = taxYearSummary({
        rows: [before, start],
        categories,
        payeeCategories,
        accounts: [],
        balances: [],
        year: target,
        zone,
      });
      return summary.noTaxKind.rowIds;
    };
    expect(idsFor(year - 1)).toEqual(["before"]);
    expect(idsFor(year)).toEqual(["start"]);
  }),
);

propTest(
  "tax: canLock is false exactly when a pending row falls in the year",
  property(world, gen.constantFrom(2025, 2026, 2027), (input, year, cx) => {
    const { rows, summary } = summaryFor(input, year);
    const pending = rows
      .filter(
        (entry) =>
          entry.status === "pending" && entry.deletedAt === null && inYear(entry, year, input.zone),
      )
      .map((entry) => entry.id);
    cx.collect(pending.length === 0 ? "can lock" : "cannot lock");
    expect(summary.canLock).toBe(pending.length === 0);
    expect([...summary.pending].sort()).toEqual([...pending].sort());
  })
    .cover("cannot lock", 20)
    .cover("can lock", 5),
);
