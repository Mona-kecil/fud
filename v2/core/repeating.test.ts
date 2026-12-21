import { describe, expect, test } from "vitest";
import { addDays, addMonths } from "./calendar.ts";
import { category, lookupOf, minor, row } from "./fixtures.ts";
import type { Dismissal, LocalDate, Transaction } from "./model.ts";
import {
  AMOUNT_TOLERANCE_PERCENT,
  MIN_PAYMENTS,
  dismissalOf,
  repeatingSeries,
  type RepeatingSeries,
} from "./repeating.ts";

const noon = (date: string) => Date.parse(`${date}T12:00:00+07:00`);
const asOf = noon("2026-10-02");
const empty = lookupOf([]);

let counter = 0;
const pay = (
  date: string,
  amount = 100_000,
  payeeKey = "SERVICE",
  over: Partial<Transaction> = {},
): Transaction =>
  row({
    id: `p${++counter}`,
    occurredAt: noon(date),
    money: { amount: minor(amount), currency: "IDR" },
    payeeKey,
    counterparty: payeeKey,
    ...over,
  });

const everyMonth = (last: string, count: number, amount?: number, payeeKey?: string) =>
  Array.from({ length: count }, (_, index) =>
    pay(addMonths(last as LocalDate, -index), amount, payeeKey),
  );
const everyDays = (last: string, step: number, count: number, amount?: number) =>
  Array.from({ length: count }, (_, index) =>
    pay(addDays(last as LocalDate, -index * step), amount),
  );

const find = (
  rows: ReadonlyArray<Transaction>,
  over: {
    lookup?: ReturnType<typeof lookupOf>;
    asOf?: number;
    dismissed?: ReadonlyArray<Dismissal>;
    zone?: "WIB" | "WITA" | "WIT";
  } = {},
) =>
  repeatingSeries(rows, over.lookup ?? empty, {
    asOf: over.asOf ?? asOf,
    zone: over.zone ?? "WIB",
    dismissed: over.dismissed ?? [],
  });

describe("what makes a series", () => {
  test("three monthly payments form a monthly series", () => {
    const [series, ...others] = find(everyMonth("2026-09-15", 3));
    expect(others).toEqual([]);
    expect(series).toMatchObject({
      payeeKey: "SERVICE",
      currency: "IDR",
      direction: "out",
      cadence: "month",
      amount: 100_000,
      lastDate: "2026-09-15",
      nextDate: "2026-10-15",
      status: "upcoming",
    });
    expect(series?.rowIds).toHaveLength(3);
  });

  test("two payments are not enough", () => {
    expect(MIN_PAYMENTS).toBe(3);
    expect(find(everyMonth("2026-09-15", 2))).toEqual([]);
    expect(find([])).toEqual([]);
  });

  test.each([
    ["week", 7, "2026-09-30"],
    ["quarter", 91, "2026-09-01"],
    ["year", 365, "2026-03-01"],
  ] as const)("a %s cadence is fitted from the gaps", (cadence, step, last) => {
    expect(find(everyDays(last, step, 4)).map((series) => series.cadence)).toEqual([cadence]);
  });

  test("a payment every two weeks fits no cadence", () => {
    expect(find(everyDays("2026-09-30", 14, 5))).toEqual([]);
  });

  test.each([
    [24, false],
    [25, true],
    [38, true],
    [39, false],
  ] as const)("a gap of %i days between payments fits a month: %s", (gap, fits) => {
    expect(find(everyDays("2026-09-30", gap, 3)).length).toBe(fits ? 1 : 0);
  });

  test("a gap that varies by a few days, as paydays do, still fits", () => {
    const dates = ["2026-06-25", "2026-07-27", "2026-08-25", "2026-09-25"];
    expect(find(dates.map((date) => pay(date, 15_000_000))).map((s) => s.cadence)).toEqual([
      "month",
    ]);
  });

  test("the cadence comes from the median gap, so an odd gap does not move it", () => {
    const rows = [
      pay("2026-04-15"),
      pay("2026-05-15"),
      pay("2026-06-15"),
      pay("2026-07-15"),
      pay("2026-08-15"),
      pay("2026-09-15"),
    ];
    expect(find(rows)[0]?.cadence).toBe("month");
  });
});

describe("missed periods", () => {
  test("one missed month inside the series does not break it", () => {
    const rows = [pay("2026-05-15"), pay("2026-06-15"), pay("2026-08-15"), pay("2026-09-15")];
    expect(find(rows).map((series) => series.cadence)).toEqual(["month"]);
    expect(find(rows)[0]?.rowIds).toHaveLength(4);
  });

  test("removing a middle payment from a long series keeps it", () => {
    const rows = everyMonth("2026-09-15", 6);
    expect(find(rows.filter((_, index) => index !== 2)).map((series) => series.cadence)).toEqual([
      "month",
    ]);
  });

  test("two missed months in a row end the run, and a run of fewer than three has no series", () => {
    const rows = [pay("2026-03-15"), pay("2026-04-15"), pay("2026-05-15"), pay("2026-09-15")];
    expect(find(rows)).toEqual([]);
  });

  test("a restart after a long gap forms a series from the new run only", () => {
    const rows = [
      ...everyMonth("2025-03-15", 3),
      pay("2026-07-15"),
      pay("2026-08-15"),
      pay("2026-09-15"),
    ];
    const series = find(rows);
    expect(series).toHaveLength(1);
    expect(series[0]?.rowIds).toHaveLength(3);
    expect(series[0]?.lastDate).toBe("2026-09-15");
  });
});

describe("amounts", () => {
  test("amounts that drift inside the tolerance stay one series", () => {
    expect(AMOUNT_TOLERANCE_PERCENT).toBe(10);
    const rows = [
      pay("2026-07-15", 100_000),
      pay("2026-08-15", 104_000),
      pay("2026-09-15", 108_000),
    ];
    const series = find(rows);
    expect(series).toHaveLength(1);
    expect(series[0]?.amount).toBe(104_000);
  });

  test("the tolerance is inclusive and one rupiah-minor beyond it splits", () => {
    const edge = [
      pay("2026-07-15", 100_000),
      pay("2026-08-15", 110_000),
      pay("2026-09-15", 100_000),
    ];
    expect(find(edge)).toHaveLength(1);
    const beyond = [
      pay("2026-07-15", 100_000),
      pay("2026-08-15", 110_001),
      pay("2026-09-15", 100_000),
    ];
    expect(find(beyond)).toEqual([]);
  });

  test("two subscriptions at one payee with different amounts form two series", () => {
    const small = everyMonth("2026-09-15", 3, 15_000);
    const large = everyMonth("2026-09-20", 3, 150_000);
    const series = find([...small, ...large]);
    expect(series.map((entry) => entry.amount)).toEqual([15_000, 150_000]);
  });

  test("a different charge between two payments of a series does not break the other series", () => {
    const rows = [...everyMonth("2026-09-15", 4), pay("2026-08-20", 5_000_000)];
    expect(find(rows).map((series) => series.amount)).toEqual([100_000]);
  });

  test("a near-amount payment that breaks the rhythm leaves no series", () => {
    const rows = [pay("2026-07-30"), pay("2026-08-17"), pay("2026-09-30")];
    expect(find(rows)).toEqual([]);
  });

  test("a payment on the same day as another counts once", () => {
    const rows = [...everyMonth("2026-09-15", 3), pay("2026-09-15")];
    const series = find(rows);
    expect(series).toHaveLength(1);
    expect(series[0]?.rowIds).toHaveLength(3);
  });
});

describe("groups", () => {
  test("currency and direction keep series apart", () => {
    const usd = everyMonth("2026-09-15", 3).map((entry) => ({
      ...entry,
      money: { amount: minor(200), currency: "USD" },
    }));
    const credits = everyMonth("2026-09-15", 3).map((entry) => ({
      ...entry,
      direction: "in" as const,
    }));
    const series = find([...everyMonth("2026-09-15", 3), ...usd, ...credits]);
    expect(series.map(({ currency, direction }) => `${currency}/${direction}`).sort()).toEqual([
      "IDR/in",
      "IDR/out",
      "USD/out",
    ]);
  });

  test("a payment in another currency or direction cannot fill a series", () => {
    const rows = [
      pay("2026-09-15"),
      pay("2026-08-15", 100_000, "SERVICE", { direction: "in" }),
      pay("2026-07-15", 100_000, "SERVICE", { money: { amount: minor(100_000), currency: "USD" } }),
    ];
    expect(find(rows)).toEqual([]);
  });

  test("money in repeats, so salary is a series", () => {
    const salary = everyMonth("2026-09-25", 4, 15_000_000, "BOSS").map((entry) => ({
      ...entry,
      direction: "in" as const,
    }));
    expect(find(salary)[0]).toMatchObject({
      direction: "in",
      cadence: "month",
      nextDate: "2026-10-25",
    });
  });

  test("the series keeps the latest counterparty spelling", () => {
    const rows = everyMonth("2026-09-15", 3).map((entry, index) => ({
      ...entry,
      counterparty: index === 0 ? " FICTIONAL   SERVICE " : "Fictional service",
    }));
    expect(find(rows)[0]?.counterparty).toBe(" FICTIONAL   SERVICE ");
  });
});

describe("which rows count", () => {
  const rows = everyMonth("2026-09-15", 3);
  const kinds = lookupOf(
    [
      category("sub", "spending"),
      { ...category("food", "spending"), inRepeatingPayments: false },
      category("moves", "internal"),
      category("pay", "income"),
    ],
    [["SERVICE", "sub"]],
  );
  const withPayee = (id: string | null) =>
    lookupOf([...kinds.categories.values()], id === null ? [] : [["SERVICE", id]]);

  test("an uncategorized payee and any category that repeats count", () => {
    expect(find(rows, { lookup: withPayee(null) })).toHaveLength(1);
    expect(find(rows, { lookup: withPayee("sub") })).toHaveLength(1);
    expect(find(rows, { lookup: withPayee("pay") })).toHaveLength(1);
  });

  test("a category that stays out of Repeating Payments hides its rows", () => {
    expect(find(rows, { lookup: withPayee("food") })).toEqual([]);
  });

  test("an internal category hides its rows", () => {
    expect(find(rows, { lookup: withPayee("moves") })).toEqual([]);
  });

  test("a row override beats the payee's category", () => {
    const overridden = rows.map((entry) => ({ ...entry, categoryOverrideId: "food" }));
    expect(find(overridden, { lookup: withPayee("sub") })).toEqual([]);
    const freed = rows.map((entry) => ({ ...entry, categoryOverrideId: "sub" }));
    expect(find(freed, { lookup: withPayee("food") })).toHaveLength(1);
  });

  test("pending and deleted rows do not count", () => {
    const [latest, ...older] = rows;
    expect(find([{ ...latest!, status: "pending", pendingReason: "draft" }, ...older])).toEqual([]);
    expect(find([{ ...latest!, deletedAt: 1 }, ...older])).toEqual([]);
  });

  test("rows at or after asOf do not count", () => {
    const later = [pay("2026-10-02"), pay("2026-10-03")];
    expect(find([...rows, ...later], { asOf: noon("2026-10-02") })).toEqual(find(rows));
    expect(find(rows, { asOf: noon("2026-09-15") })).toEqual([]);
  });
});

describe("the next date", () => {
  test.each([
    [["2025-11-30", "2025-12-31", "2026-01-31"], "2026-02-28"],
    [["2023-11-30", "2023-12-31", "2024-01-31"], "2024-02-29"],
    [["2026-01-31", "2026-02-28", "2026-03-31"], "2026-04-30"],
    [["2025-10-31", "2025-11-30", "2025-12-31"], "2026-01-31"],
  ] as const)("monthly payments %j next fall on %s", (dates, next) => {
    const series = find(
      dates.map((date) => pay(date)),
      { asOf: noon(addDays(next as LocalDate, -1)) },
    );
    expect(series[0]?.nextDate).toBe(next);
  });

  test("a payment clamped to 28 February still predicts 31 March", () => {
    const rows = [pay("2025-12-31"), pay("2026-01-31"), pay("2026-02-28")];
    expect(find(rows, { asOf: noon("2026-03-01") })[0]).toMatchObject({
      lastDate: "2026-02-28",
      nextDate: "2026-03-31",
    });
  });

  test("the due date after a clamped month returns to the usual day, then clamps again", () => {
    const rows = [pay("2026-01-31"), pay("2026-02-28"), pay("2026-03-31")];
    const [series] = find(rows, { asOf: noon("2026-04-02") });
    expect(series).toMatchObject({ nextDate: "2026-04-30", lapsesAfter: "2026-05-31" });
    const lapse = find([...rows, pay("2026-04-30")], { asOf: noon("2026-05-01") })[0];
    expect(lapse?.nextDate).toBe("2026-05-31");
  });

  test.each([
    [
      "the most common day wins",
      ["2026-05-10", "2026-06-10", "2026-07-10", "2026-08-13"],
      "2026-09-10",
    ],
    [
      "a tie goes to the latest payment's day",
      ["2026-05-10", "2026-06-10", "2026-07-13", "2026-08-13"],
      "2026-09-13",
    ],
    [
      "a tie goes to the latest payment's day, the other way",
      ["2026-05-13", "2026-06-13", "2026-07-10", "2026-08-10"],
      "2026-09-10",
    ],
  ] as const)("the usual day of month: %s", (_name, dates, next) => {
    expect(find(dates.map((date) => pay(date)))[0]?.nextDate).toBe(next);
  });

  test("a quarterly series anchors to its usual day too", () => {
    const rows = [pay("2025-07-31"), pay("2025-10-31"), pay("2026-01-31"), pay("2026-04-30")];
    expect(find(rows, { asOf: noon("2026-05-05") })[0]?.nextDate).toBe("2026-07-31");
  });

  test("a weekly series stays last payment plus seven days", () => {
    expect(find(everyDays("2026-09-30", 7, 4), { asOf: noon("2026-10-01") })[0]?.nextDate).toBe(
      "2026-10-07",
    );
  });

  test("a yearly series that last paid on 29 February moves to 28 February", () => {
    const rows = [pay("2022-02-28"), pay("2023-02-28"), pay("2024-02-29")];
    expect(find(rows, { asOf: noon("2024-06-01") })[0]).toMatchObject({
      cadence: "year",
      nextDate: "2025-02-28",
    });
  });

  test("a quarterly series adds three calendar months", () => {
    const rows = [pay("2026-01-31"), pay("2026-04-30"), pay("2026-07-31")];
    expect(find(rows, { asOf: noon("2026-08-05") })[0]).toMatchObject({
      cadence: "quarter",
      nextDate: "2026-10-31",
    });
  });

  test("a weekly series adds seven days", () => {
    expect(find(everyDays("2026-09-30", 7, 4), { asOf: noon("2026-10-01") })[0]?.nextDate).toBe(
      "2026-10-07",
    );
  });

  test("the date follows the Owner's zone", () => {
    const rows = ["2026-01-31T16:30:00Z", "2026-02-28T16:30:00Z", "2026-03-31T16:30:00Z"].map(
      (at) => pay("2026-01-01", 100_000, "SERVICE", { occurredAt: Date.parse(at) }),
    );
    const next = (zone: "WIB" | "WITA" | "WIT") =>
      find(rows, { zone, asOf: Date.parse("2026-04-01T00:00:00Z") })[0]?.nextDate;
    expect(next("WIB")).toBe("2026-04-30");
    expect(next("WITA")).toBe("2026-05-01");
  });
});

describe("when a series is no longer active", () => {
  const rows = everyMonth("2026-09-15", 3);
  const at = (date: string) => ({ asOf: noon(date) });

  test("it is upcoming through the due date", () => {
    expect(find(rows, at("2026-10-15"))[0]?.status).toBe("upcoming");
  });

  test("it is late after the due date and stays active for one more period", () => {
    expect(find(rows, at("2026-10-16"))[0]?.status).toBe("late");
    expect(find(rows, at("2026-11-15"))[0]).toMatchObject({
      status: "late",
      lapsesAfter: "2026-11-15",
    });
  });

  test("it drops out once the next period also passes without a payment", () => {
    expect(find(rows, at("2026-11-16"))).toEqual([]);
  });

  test("a weekly series lapses a week after its due date", () => {
    const weekly = everyDays("2026-09-30", 7, 4);
    expect(find(weekly, at("2026-10-14"))).toHaveLength(1);
    expect(find(weekly, at("2026-10-15"))).toEqual([]);
  });
});

describe("dismissals", () => {
  const rows = everyMonth("2026-09-15", 3);
  const latest = rows[0]!.occurredAt;
  const dismissal = (over: Partial<Dismissal> = {}): Dismissal => ({
    payeeKey: "SERVICE",
    currency: "IDR",
    direction: "out",
    amount: minor(100_000),
    endedAt: latest,
    ...over,
  });

  test.each([0, 1])("an end %i ms after the latest payment hides the series", (offset) => {
    expect(find(rows)).toHaveLength(1);
    expect(find(rows, { dismissed: [dismissal({ endedAt: latest + offset })] })).toEqual([]);
  });

  test("an end before the latest payment leaves the series visible", () => {
    expect(find(rows, { dismissed: [dismissal({ endedAt: latest - 1 })] })).toEqual(find(rows));
  });

  test("a new payment after the end brings the series back", () => {
    const next = pay("2026-10-15");
    const later = { asOf: noon("2026-10-16"), dismissed: [dismissal()] };
    expect(find(rows, later)).toEqual([]);
    expect(find([...rows, next], later)[0]).toMatchObject({ lastDate: "2026-10-15" });
  });

  test("a dismissal applies only to its payee, currency, direction and amount", () => {
    const other = [
      ...rows,
      ...everyMonth("2026-09-15", 3, 100_000, "OTHER"),
      ...rows.map((entry) => ({ ...entry, money: { amount: minor(100_000), currency: "USD" } })),
      ...rows.map((entry) => ({ ...entry, direction: "in" as const })),
      ...everyMonth("2026-09-20", 3, 900_000),
    ];
    const kept = find(other, { dismissed: [dismissal()] }).map(
      ({ payeeKey, currency, direction, amount }) =>
        `${payeeKey}/${currency}/${direction}/${amount}`,
    );
    expect(kept.sort()).toEqual([
      "OTHER/IDR/out/100000",
      "SERVICE/IDR/in/100000",
      "SERVICE/IDR/out/900000",
      "SERVICE/USD/out/100000",
    ]);
  });

  test("a dismissal matches a series whose amount drifted inside the tolerance", () => {
    expect(find(rows, { dismissed: [dismissal({ amount: minor(105_000) })] })).toEqual([]);
    expect(find(rows, { dismissed: [dismissal({ amount: minor(150_000) })] })).toHaveLength(1);
  });

  test("dismissalOf records a series so that it stays hidden until a later payment", () => {
    const series = find(rows)[0] as RepeatingSeries;
    expect(dismissalOf(series, latest + 5)).toEqual({
      payeeKey: "SERVICE",
      currency: "IDR",
      direction: "out",
      amount: 100_000,
      endedAt: latest + 5,
    });
    expect(find(rows, { dismissed: [dismissalOf(series, latest)] })).toEqual([]);
  });
});

describe("ordering", () => {
  test("series sort by next date, then payee, without changing the input", () => {
    const rows = [
      ...everyMonth("2026-09-20", 3, 100_000, "ZEBRA"),
      ...everyMonth("2026-09-30", 3, 100_000, "EARLY"),
      ...everyMonth("2026-09-20", 3, 100_000, "ALPHA"),
    ];
    const original = structuredClone(rows);
    rows.forEach(Object.freeze);
    Object.freeze(rows);
    expect(find(rows).map(({ payeeKey, nextDate }) => ({ payeeKey, nextDate }))).toEqual([
      { payeeKey: "ALPHA", nextDate: "2026-10-20" },
      { payeeKey: "ZEBRA", nextDate: "2026-10-20" },
      { payeeKey: "EARLY", nextDate: "2026-10-30" },
    ]);
    expect(rows).toEqual(original);
  });
});
