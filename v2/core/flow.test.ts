import { describe, expect, test } from "vitest";
import {
  categoryOf,
  mergeTotals,
  classify,
  countedAmount,
  flowOf,
  kindOf,
  netSpent,
  totals,
  totalsByDate,
  totalsByMonth,
} from "./flow.ts";
import { category, lookupOf, minor, row } from "./fixtures.ts";
import type { CategoryKind, Direction } from "./model.ts";

const at = (iso: string) => Date.parse(iso);
const cats = lookupOf(
  [
    category("food", "spending"),
    category("salary", "income"),
    category("own", "internal"),
    category("rent", "spending"),
  ],
  [
    ["SHOP", "food"],
    ["BOSS", "salary"],
    ["MYBANK", "own"],
    ["LANDLORD", "rent"],
    ["STRANGER", null],
  ],
);
const idr = (amount: number) => ({ amount: minor(amount), currency: "IDR" });

describe("how a row counts", () => {
  test.each([
    ["out", "spending", "spent"],
    ["in", "spending", "refund"],
    ["in", "income", "income"],
    ["out", "income", "incomeReversal"],
    ["out", "internal", "internal"],
    ["in", "internal", "internal"],
    ["out", null, "uncategorized"],
    ["in", null, "uncategorized"],
  ] as const)(
    "%s in a %s category is %s",
    (direction: Direction, kind: CategoryKind | null, expected) => {
      expect(classify(direction, kind)).toBe(expected);
    },
  );

  test("the category comes from the override, else the payee's", () => {
    expect(kindOf(row({ payeeKey: "SHOP" }), cats)).toBe("spending");
    expect(kindOf(row({ payeeKey: "SHOP", categoryOverrideId: "salary" }), cats)).toBe("income");
    expect(kindOf(row({ payeeKey: "BOSS", categoryOverrideId: "food" }), cats)).toBe("spending");
  });

  test("a payee with no category, or no record, leaves the row uncategorized", () => {
    expect(kindOf(row({ payeeKey: "STRANGER" }), cats)).toBeNull();
    expect(kindOf(row({ payeeKey: "UNKNOWN" }), cats)).toBeNull();
  });

  test("an override naming no category leaves the row uncategorized", () => {
    expect(kindOf(row({ payeeKey: "SHOP", categoryOverrideId: "gone" }), cats)).toBeNull();
  });

  test("an archived category still classifies its rows", () => {
    const archived = lookupOf(
      [{ ...category("old", "spending"), archivedAt: 1 }],
      [["SHOP", "old"]],
    );
    expect(kindOf(row(), archived)).toBe("spending");
  });

  test("one category change reclassifies every row of its payees", () => {
    const rows = [row({ money: idr(500) }), row({ money: idr(300), direction: "in" })];
    expect(totals(rows, cats)).toMatchObject({ spent: 500, refunds: 300 });
    const asIncome = lookupOf([category("food", "income")], [["SHOP", "food"]]);
    expect(totals(rows, asIncome)).toMatchObject({
      spent: 0,
      refunds: 0,
      income: 300,
      incomeReversals: 500,
    });
  });
});

describe("what an amount is", () => {
  test("an IDR row counts its own amount", () => {
    expect(countedAmount(row({ money: idr(500) }))).toBe(500);
  });

  test("a foreign row counts its rupiah value when it has one", () => {
    const usd = { amount: minor(1325), currency: "USD" };
    const converted = {
      amount: minor(21_000_000),
      rate: "15849",
      rateDate: "2026-12-16" as never,
      rateSource: "statement" as const,
    };
    expect(countedAmount(row({ money: usd, idr: converted }))).toBe(21_000_000);
  });

  test("a foreign row with no rupiah value counts nothing", () => {
    expect(countedAmount(row({ money: { amount: minor(1325), currency: "USD" } }))).toBeNull();
    expect(flowOf(row({ money: { amount: minor(1325), currency: "USD" } }), cats)).toBeNull();
  });

  test("a pending or deleted row counts nothing", () => {
    expect(countedAmount(row({ status: "pending", pendingReason: "grounding" }))).toBeNull();
    expect(countedAmount(row({ deletedAt: 1 }))).toBeNull();
    expect(flowOf(row({ deletedAt: 1 }), cats)).toBeNull();
  });
});

describe("totals", () => {
  test("spent nets refunds and leaves out own-account moves and foreign amounts at every size", () => {
    const rows = [
      row({ occurredAt: at("2026-10-01T00:00:00+07:00"), money: idr(79_999_999) }),
      row({ occurredAt: at("2026-10-01T01:00:00+07:00"), money: idr(80_000_000) }),
      row({ occurredAt: at("2026-10-02T00:00:00+07:00"), money: idr(200), payeeKey: "LANDLORD" }),
      row({
        occurredAt: at("2026-10-02T01:00:00+07:00"),
        money: idr(50),
        payeeKey: "LANDLORD",
        direction: "in",
      }),
      row({ occurredAt: at("2026-10-02T02:00:00+07:00"), money: idr(80_000_000), direction: "in" }),
      row({ occurredAt: at("2026-10-02T03:00:00+07:00"), money: idr(30), direction: "in" }),
      row({
        occurredAt: at("2026-10-02T04:00:00+07:00"),
        money: idr(900_000_000),
        payeeKey: "MYBANK",
      }),
      row({
        occurredAt: at("2026-10-02T05:00:00+07:00"),
        money: { amount: minor(900_000_000), currency: "EUR" },
      }),
    ];
    const original = structuredClone(rows);
    const result = totals(rows, cats);
    expect(netSpent(result)).toBe(80_000_119);
    expect(result).toMatchObject({
      spent: 160_000_199,
      refunds: 80_000_080,
      internal: 900_000_000,
    });
    expect(rows).toEqual(original);
  });

  test("income stays apart from spending and does not offset it", () => {
    const result = totals(
      [
        row({ money: idr(100_000) }),
        row({ payeeKey: "BOSS", direction: "in", money: idr(5_000_000) }),
      ],
      cats,
    );
    expect(netSpent(result)).toBe(100_000);
    expect(result).toMatchObject({ spent: 100_000, income: 5_000_000, net: 4_900_000 });
  });

  test("an income reversal lowers income", () => {
    const result = totals(
      [
        row({ payeeKey: "BOSS", direction: "in", money: idr(5_000_000) }),
        row({ payeeKey: "BOSS", direction: "out", money: idr(1_000_000) }),
      ],
      cats,
    );
    expect(result).toMatchObject({ income: 5_000_000, incomeReversals: 1_000_000, net: 4_000_000 });
  });

  test("net is income less reversals less net spent", () => {
    const result = totals(
      [
        row({ money: idr(700) }),
        row({ money: idr(200), direction: "in" }),
        row({ payeeKey: "BOSS", direction: "in", money: idr(1000) }),
        row({ payeeKey: "BOSS", direction: "out", money: idr(50) }),
      ],
      cats,
    );
    expect(result.net).toBe(1000 - 50 - (700 - 200));
  });

  test("an uncategorized row is shown apart and counts in no total", () => {
    const result = totals(
      [
        row({ payeeKey: "STRANGER", money: idr(900) }),
        row({ payeeKey: "STRANGER", direction: "in", money: idr(400) }),
        row({ payeeKey: "STRANGER", status: "pending", money: idr(1) }),
      ],
      cats,
    );
    expect(result.uncategorized).toEqual({ count: 2, out: 900, in: 400 });
    expect(result).toMatchObject({
      spent: 0,
      refunds: 0,
      income: 0,
      incomeReversals: 0,
      internal: 0,
      net: 0,
    });
  });

  test("a foreign row with a rupiah value counts as that value", () => {
    const converted = {
      amount: minor(210_000),
      rate: "15849",
      rateDate: "2026-12-16" as never,
      rateSource: "statement" as const,
    };
    const result = totals(
      [row({ money: { amount: minor(1325), currency: "USD" }, idr: converted })],
      cats,
    );
    expect(result.spent).toBe(210_000);
  });

  test("a row with a category override counts under it", () => {
    const result = totals([row({ money: idr(100), categoryOverrideId: "own" })], cats);
    expect(result).toMatchObject({ spent: 0, internal: 100 });
  });

  test("no rows give zero totals", () => {
    expect(totals([], cats)).toEqual({
      spent: 0,
      refunds: 0,
      income: 0,
      incomeReversals: 0,
      internal: 0,
      net: 0,
      uncategorized: { count: 0, out: 0, in: 0 },
    });
  });
});

describe("totals by day and month", () => {
  const rows = [
    row({ id: "big", occurredAt: at("2026-10-08T17:00:00Z"), money: idr(100_000_000) }),
    row({
      id: "back",
      occurredAt: at("2026-10-08T17:00:00Z"),
      money: idr(100_000),
      direction: "in",
    }),
    row({
      id: "other",
      occurredAt: at("2026-10-08T17:00:00Z"),
      money: { amount: minor(100_000), currency: "USD" },
    }),
    row({ id: "moved", occurredAt: at("2026-10-08T17:00:00Z"), payeeKey: "MYBANK" }),
    row({
      id: "previous",
      occurredAt: at("2026-10-08T16:59:59Z"),
      money: idr(100_000),
      direction: "in",
    }),
  ];

  test("a day's net spent splits at local midnight", () => {
    const days = totalsByDate(rows, cats, "WIB");
    expect([...days.keys()].sort()).toEqual(["2026-10-08", "2026-10-09"]);
    expect(netSpent(days.get("2026-10-09" as never)!)).toBe(99_900_000);
    expect(netSpent(days.get("2026-10-08" as never)!)).toBe(-100_000);
  });

  test("another zone moves the same rows to other days", () => {
    const days = totalsByDate(rows, cats, "WIT");
    expect([...days.keys()]).toEqual(["2026-10-09"]);
  });

  test("local cutoffs hold across a leap day", () => {
    const edge = [
      row({ occurredAt: at("2028-02-28T16:59:59Z") }),
      row({ occurredAt: at("2028-02-28T17:00:00Z") }),
      row({ occurredAt: at("2028-03-01T16:59:59Z") }),
      row({ occurredAt: at("2028-03-01T17:00:00Z") }),
    ];
    expect([...totalsByDate(edge, cats, "WIB").keys()].sort()).toEqual([
      "2028-02-28",
      "2028-02-29",
      "2028-03-01",
      "2028-03-02",
    ]);
  });

  test("months split at local midnight on the first", () => {
    const edge = [
      row({ occurredAt: at("2026-09-30T16:59:59.999Z"), money: idr(1) }),
      row({ occurredAt: at("2026-09-30T17:00:00Z"), money: idr(10) }),
    ];
    const months = totalsByMonth(edge, cats, "WIB");
    expect(months.get("2026-09" as never)?.spent).toBe(1);
    expect(months.get("2026-10" as never)?.spent).toBe(10);
  });

  test("a row that counts nothing still leaves no empty day", () => {
    expect(totalsByDate([row({ deletedAt: 1 })], cats, "WIB").size).toBe(0);
  });

  test("the day totals add up to the overall totals", () => {
    const days = [...totalsByDate(rows, cats, "WIB").values()];
    expect(days.reduce((sum, day) => sum + day.spent, 0)).toBe(totals(rows, cats).spent);
  });
});

describe("category lookup and merging", () => {
  test("categoryOf returns the override's category, else the payee's", () => {
    expect(categoryOf(row({ payeeKey: "SHOP" }), cats)?.id).toBe("food");
    expect(categoryOf(row({ payeeKey: "SHOP", categoryOverrideId: "salary" }), cats)?.id).toBe(
      "salary",
    );
    expect(categoryOf(row({ payeeKey: "STRANGER" }), cats)).toBeNull();
    expect(categoryOf(row({ categoryOverrideId: "gone" }), cats)).toBeNull();
  });

  test("mergeTotals adds every field", () => {
    const first = totals(
      [row({ money: idr(500) }), row({ payeeKey: "STRANGER", money: idr(7) })],
      cats,
    );
    const second = totals(
      [
        row({ payeeKey: "BOSS", direction: "in", money: idr(900) }),
        row({ payeeKey: "MYBANK", money: idr(4) }),
      ],
      cats,
    );
    expect(mergeTotals([first, second])).toEqual({
      spent: 500,
      refunds: 0,
      income: 900,
      incomeReversals: 0,
      internal: 4,
      net: 400,
      uncategorized: { count: 1, out: 7, in: 0 },
    });
    expect(mergeTotals([])).toEqual(totals([], cats));
  });
});
