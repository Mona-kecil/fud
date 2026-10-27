import { expect, test } from "vitest";
import { groups, type GroupId } from "../domain/groups";
import {
  groupsAgainstUsual,
  isBigPayment,
  monthEnd,
  repeatingPayments,
  shiftMonth,
  summarizeMonth,
  summarizePayee,
  summarizeTrends,
} from "../domain/spendingRules";

const day = 24 * 60 * 60 * 1000;
const asOf = Date.parse("2026-10-02T12:00:00+07:00");
const transaction = (
  date: string | number,
  amountMinor = 100,
  counterparty = "Fictional service",
  fields: { currency?: string; direction?: "debit" | "credit" } = {},
) => ({
  occurredAt: typeof date === "string" ? Date.parse(date) : date,
  amountMinor,
  counterparty,
  currency: "IDR",
  direction: "debit" as "debit" | "credit",
  ...fields,
});
const payees = new Map<string, GroupId>();
const pair = (interval = 30, age = 2) => [
  transaction(asOf - age * day),
  transaction(asOf - (age + interval) * day),
];

test("Against a past month uses each prior month in full and limits history to six months", () => {
  const rows = [
    transaction("2025-07-01T00:00:00+07:00", 99999),
    transaction("2025-10-30T23:59:59.999+07:00", 110),
    transaction("2025-11-30T23:59:59.999+07:00", 220),
    transaction("2025-12-31T23:59:59.999+07:00", 330),
    transaction("2026-01-31T23:59:59.999+07:00", 440),
    transaction("2026-02-28T23:59:59.999+07:00", 550),
    transaction("2026-03-01T00:00:00+07:00", 99999),
  ];
  expect(groupsAgainstUsual(rows, payees, "2026-02")).toEqual([
    { group: null, amountMinor: 550, usualMinor: 275 },
  ]);
});

test.each([
  ["2026", "2025", "28"],
  ["2024", "2023", "29"],
])("Against day N caps the comparison at February %s's last day", (year, previousYear, lastDay) => {
  const rows = [
    transaction(`${previousYear}-12-30T23:59:59.999+07:00`, 300),
    transaction(`${previousYear}-12-31T00:00:00+07:00`, 3000),
    transaction(`${year}-01-30T23:59:59.999+07:00`, 100),
    transaction(`${year}-01-31T00:00:00+07:00`, 1000),
    transaction(`${year}-02-${lastDay}T23:59:59.999+07:00`, 200),
    transaction(`${year}-03-30T16:59:59.999Z`, 400),
    transaction(`${year}-03-30T17:00:00Z`, 99999),
  ];
  expect(groupsAgainstUsual(rows, payees, `${year}-03`, 30)).toEqual([
    { group: null, amountMinor: 400, usualMinor: 200 },
  ]);
  expect(groupsAgainstUsual(rows, payees, `${year}-03`, 31)).toEqual([
    { group: null, amountMinor: 100399, usualMinor: 1100 },
  ]);
});

test("Against needs three counted prior months for a usual", () => {
  const rows = [
    transaction("2026-07-01T00:00:00+07:00", 100),
    transaction("2026-08-01T00:00:00+07:00", 300),
    transaction("2026-10-01T00:00:00+07:00", 200),
  ];
  expect(groupsAgainstUsual(rows, payees, "2026-10", 9)).toEqual([
    { group: null, amountMinor: 200, usualMinor: null },
  ]);
  expect(groupsAgainstUsual(rows.slice(0, 2), payees, "2026-10", 9)).toEqual([]);
});

test("Against counts months without the Group as zero, including own and foreign-only months", () => {
  const rows = [
    transaction("2026-07-01T00:00:00+07:00", 100, "Fictional cafe"),
    transaction("2026-08-01T00:00:00+07:00", 300, "Fictional cafe"),
    transaction("2026-09-20T00:00:00+07:00", 9999, "Fictional account"),
    transaction("2026-10-01T00:00:00+07:00", 200, "Fictional cafe"),
  ];
  const map = new Map<string, GroupId>([
    ["FICTIONAL CAFE", "food"],
    ["FICTIONAL ACCOUNT", "own"],
  ]);
  const expected = [{ group: "food", amountMinor: 200, usualMinor: 100 }];
  expect(groupsAgainstUsual(rows, map, "2026-10", 9)).toEqual(expected);
  expect(
    groupsAgainstUsual(
      rows.map((row) =>
        row.counterparty === "Fictional account" ? { ...row, currency: "USD" } : row,
      ),
      map,
      "2026-10",
      9,
    ),
  ).toEqual(expected);
});

test("Against excludes own and foreign Spent, nets credits, follows Group order, and puts Not grouped last", () => {
  const rows = [
    transaction("2026-10-01T00:00:00+07:00", 9999),
    transaction("2026-10-01T00:00:00+07:00", 500, "Fictional rent"),
    transaction("2026-10-01T00:00:00+07:00", 100, "Fictional cafe"),
    transaction("2026-10-01T00:00:00+07:00", 30, " fictional   CAFE ", { direction: "credit" }),
    transaction("2026-10-01T00:00:00+07:00", 99999, "Fictional account"),
    transaction("2026-10-01T00:00:00+07:00", 99999, "Fictional foreign", { currency: "USD" }),
  ];
  const map = new Map<string, GroupId>([
    ["FICTIONAL RENT", "rent"],
    ["FICTIONAL CAFE", "food"],
    ["FICTIONAL ACCOUNT", "own"],
    ["FICTIONAL FOREIGN", "travel"],
  ]);
  const originalRows = structuredClone(rows);
  const originalMap = new Map(map);
  expect(groupsAgainstUsual(rows, map, "2026-10", 9)).toEqual([
    { group: "food", amountMinor: 70, usualMinor: null },
    { group: "rent", amountMinor: 500, usualMinor: null },
    { group: null, amountMinor: 9999, usualMinor: null },
  ]);
  expect(rows).toEqual(originalRows);
  expect(map).toEqual(originalMap);
});

test("Against includes a usual without current Spent and leaves out Groups with neither", () => {
  const rows = [
    ...["07", "08", "09"].map((month, index) =>
      transaction(`2026-${month}-01T00:00:00+07:00`, (index + 1) * 100, "Fictional rent"),
    ),
    transaction("2026-07-20T00:00:00+07:00", 100, "Fictional cafe"),
    transaction("2026-10-01T00:00:00+07:00", 500, "Fictional foreign", { currency: "USD" }),
  ];
  const map = new Map<string, GroupId>([
    ["FICTIONAL CAFE", "food"],
    ["FICTIONAL RENT", "rent"],
    ["FICTIONAL FOREIGN", "travel"],
    ["FICTIONAL ABSENT", "health"],
  ]);
  expect(groupsAgainstUsual(rows, map, "2026-10", 9)).toEqual([
    { group: "food", amountMinor: 0, usualMinor: 0 },
    { group: "rent", amountMinor: 0, usualMinor: 200 },
  ]);
  expect(groupsAgainstUsual([], map, "2026-10", 9)).toEqual([]);
  expect(
    groupsAgainstUsual(
      [
        transaction("2026-10-01T00:00:00+07:00", 100),
        transaction("2026-10-02T00:00:00+07:00", 100, undefined, { direction: "credit" }),
      ],
      map,
      "2026-10",
      9,
    ),
  ).toEqual([]);
});

test.each([9, 31])("Against current-month values equal Trends through day %s", (throughDay) => {
  const rows = [
    ...["07", "08", "09"].flatMap((month, index) => [
      transaction(`2026-${month}-01T00:00:00+07:00`, (index + 1) * 100, "Fictional cafe"),
      transaction(`2026-${month}-20T00:00:00+07:00`, (index + 1) * 1000, "Fictional rent"),
      transaction(`2026-${month}-09T23:59:59.999+07:00`, 50),
    ]),
    transaction("2026-10-09T23:59:59.999+07:00", 276, "Fictional cafe"),
    transaction("2026-10-10T00:00:00+07:00", 100, "Fictional rent"),
  ];
  const map = new Map<string, GroupId>([
    ["FICTIONAL CAFE", "food"],
    ["FICTIONAL RENT", "rent"],
  ]);
  const today = `2026-10-${String(throughDay).padStart(2, "0")}`;
  const expected = summarizeTrends(rows, map, today)
    .groups.filter(({ amountMinor, usualMinor }) => amountMinor !== 0 || usualMinor !== null)
    .map(({ group, amountMinor, usualMinor }) => ({ group, amountMinor, usualMinor }));
  expect(groupsAgainstUsual(rows, map, "2026-10", throughDay)).toEqual(expected);
});

test("Payee stats net credits, count every Transaction, average only IDR debits, and use Jakarta dates", () => {
  const rows = [
    transaction("2026-08-31T17:00:00Z", 101),
    transaction("2026-09-02T00:00:00+07:00", 200),
    transaction("2026-10-01T16:59:59.999Z", 50, undefined, { direction: "credit" }),
    transaction("2026-10-01T17:00:00Z", 9000, undefined, { currency: "USD" }),
    transaction("2026-09-01T00:00:00+07:00", 1000, undefined, {
      currency: "USD",
      direction: "credit",
    }),
  ];
  const original = structuredClone(rows);
  const summary = summarizePayee(rows, "food", "2026-10-09");
  expect(summary).toMatchObject({
    spentMinor: 251,
    count: 5,
    averageDebitMinor: 151,
    firstDate: "2026-09-01",
    latestDate: "2026-10-02",
    months: [
      { month: "2026-09", amountMinor: 301 },
      { month: "2026-10", amountMinor: -50 },
    ],
  });
  expect(summary.transactions.map(({ occurredAt }) => occurredAt)).toEqual(
    rows.map(({ occurredAt }) => occurredAt).sort((a, b) => b - a),
  );
  expect(rows).toEqual(original);
});

test("Payee bars span twelve months, clamp to its first Transaction, keep gaps and cut through today", () => {
  const rows = [
    transaction("2024-01-01T00:00:00+07:00", 999),
    transaction("2025-10-31T16:59:59.999Z", 999),
    transaction("2025-10-31T17:00:00Z", 100),
    transaction("2026-10-09T23:59:59.999+07:00", 200),
    transaction("2026-10-10T00:00:00+07:00", 999),
  ];
  const summary = summarizePayee(rows, null, "2026-10-09");
  expect(summary.months.map(({ month }) => month)).toEqual(
    Array.from({ length: 12 }, (_, index) => shiftMonth("2025-11", index)),
  );
  expect(summary.months[0].amountMinor).toBe(100);
  expect(summary.months[1].amountMinor).toBe(0);
  expect(summary.months.at(-1)?.amountMinor).toBe(200);
  expect(summary.count).toBe(5);
  expect(summarizePayee(rows.slice(-2), null, "2026-10-09").months).toEqual([
    { month: "2026-10", amountMinor: 200 },
  ]);
});

test("My accounts retains its IDR net in Payee stats and bars", () => {
  const rows = [
    transaction("2026-10-01T00:00:00+07:00", 1000),
    transaction("2026-10-02T00:00:00+07:00", 300, undefined, { direction: "credit" }),
  ];
  expect(summarizePayee(rows, "own", "2026-10-09")).toMatchObject({
    group: "own",
    spentMinor: 700,
    count: 2,
    averageDebitMinor: 1000,
    months: [{ month: "2026-10", amountMinor: 700 }],
  });
});

test("an empty Payee or one without IDR debits has no average", () => {
  expect(summarizePayee([], null, "2026-10-09")).toEqual({
    today: "2026-10-09",
    group: null,
    spentMinor: 0,
    count: 0,
    averageDebitMinor: null,
    firstDate: null,
    latestDate: null,
    months: [],
    transactions: [],
  });
  expect(
    summarizePayee(
      [
        transaction("2026-10-01T00:00:00+07:00", 100, undefined, { direction: "credit" }),
        transaction("2026-10-02T00:00:00+07:00", 500, undefined, { currency: "EUR" }),
      ],
      null,
      "2026-10-09",
    ),
  ).toMatchObject({ spentMinor: -100, count: 2, averageDebitMinor: null });
});

test.each(["debit", "credit"] as const)(
  "categories cannot override the Owner threshold for %s",
  (direction) => {
    const row = { amountMinor: 100, currency: "IDR", direction };
    for (const group of [null, ...groups.map(({ id }) => id)]) {
      expect(isBigPayment({ ...row, group })).toBe(false);
      expect(isBigPayment({ ...row, group, amountMinor: 79_999_999 })).toBe(false);
      expect(isBigPayment({ ...row, group, amountMinor: 80_000_000 })).toBe(group !== "own");
      expect(isBigPayment({ ...row, group }, 100)).toBe(group !== "own");
      expect(isBigPayment({ ...row, group }, 101)).toBe(false);
    }
    expect(isBigPayment({ ...row, group: "own", amountMinor: 900_000_000 })).toBe(false);
    expect(
      isBigPayment({ ...row, group: "travel", currency: "USD", amountMinor: 900_000_000 }),
    ).toBe(false);
  },
);

test.each([
  ["Rp 900,000", 90_000_000],
  ["Rp 1,000,000", 100_000_000],
] as const)("%s cash withdrawals count as Big", (_, amountMinor) => {
  expect(isBigPayment({ amountMinor, currency: "IDR", direction: "debit", group: "wallets" })).toBe(
    true,
  );
});

test("Everyday and Big net their refunds, exclude own and foreign amounts, and add up to Spent", () => {
  const rows = [
    transaction("2026-10-01T00:00:00+07:00", 79_999_999, "Fictional below threshold"),
    transaction("2026-10-01T01:00:00+07:00", 80_000_000, "Fictional threshold"),
    transaction("2026-10-02T00:00:00+07:00", 200, "Fictional rent"),
    transaction("2026-10-02T01:00:00+07:00", 50, "Fictional rent", { direction: "credit" }),
    transaction("2026-10-02T02:00:00+07:00", 80_000_000, "Fictional threshold", {
      direction: "credit",
    }),
    transaction("2026-10-02T03:00:00+07:00", 30, "Fictional below threshold", {
      direction: "credit",
    }),
    transaction("2026-10-02T04:00:00+07:00", 900_000_000, "Fictional account"),
    transaction("2026-10-02T05:00:00+07:00", 900_000_000, "Fictional travel", { currency: "EUR" }),
  ];
  const original = structuredClone(rows);
  const summary = summarizeMonth(
    rows,
    new Map([
      ["FICTIONAL RENT", "rent"],
      ["FICTIONAL ACCOUNT", "own"],
      ["FICTIONAL TRAVEL", "travel"],
    ]),
    "2026-10",
    2,
  );
  expect(summary.everydayMinor).toBe(80_000_119);
  expect(summary.bigMinor).toBe(0);
  expect(summary.spentMinor).toBe(80_000_119);
  expect(summary.spentMinor).toBe(summary.everydayMinor + summary.bigMinor);
  expect(summary.normalMinor).toBeNull();
  expect(summary.pace.everydayMinor).toEqual([79_999_999, 80_000_119]);
  expect(summary.pace.normalMinor).toBeNull();
  expect(summary.transactions.map(({ big }) => big)).toEqual([
    false,
    false,
    false,
    true,
    false,
    false,
    true,
    false,
  ]);
  expect(rows).toEqual(original);
});

test("prior Big Payments leave Pace unchanged while small Education stays Everyday", () => {
  const everyday = ["07", "08", "09"].map((month, index) =>
    transaction(`2026-${month}-01T00:00:00+07:00`, (index + 1) * 10_000),
  );
  const big = ["07", "08", "09"].flatMap((month, index) => [
    transaction(`2026-${month}-01T00:00:00+07:00`, 80_000_000 + index * 10_000_000),
    transaction(`2026-${month}-02T00:00:00+07:00`, 100, "Fictional tuition"),
  ]);
  const current = [
    transaction("2026-10-01T00:00:00+07:00", 15_000),
    transaction("2026-10-02T00:00:00+07:00", 500_000_000),
  ];
  const map = new Map<string, GroupId>([["FICTIONAL TUITION", "education"]]);
  const summary = summarizeMonth([...everyday, ...big, ...current], map, "2026-10", 2);
  expect(summary.normalMinor).toBe(20_100);
  expect(summary.pace.normalMinor).toEqual([20_000, ...Array(30).fill(20_100)]);
  expect(summary.pace.everydayMinor).toEqual([15_000, 15_000]);
  expect(summary.spentMinor).toBe(500_015_000);
});

test("Trends contains twelve calendar months, keeps gaps, and cuts the current Jakarta month through today", () => {
  const rows = [
    transaction("2025-10-31T16:59:59.999Z", 999),
    transaction("2025-10-31T17:00:00Z", 100),
    transaction("2026-10-01T00:00:00+07:00", 300, "Fictional rent"),
    transaction("2026-10-09T23:59:59.999+07:00", 20),
    transaction("2026-10-10T00:00:00+07:00", 999),
    transaction("2026-11-01T00:00:00+07:00", 999),
  ];
  const original = structuredClone(rows);
  const trends = summarizeTrends(rows, new Map([["FICTIONAL RENT", "rent"]]), "2026-10-09");
  expect(trends.months.map(({ month }) => month)).toEqual(
    Array.from({ length: 12 }, (_, index) => shiftMonth("2025-11", index)),
  );
  expect(trends.months[0]).toEqual({
    month: "2025-11",
    spentMinor: 100,
    everydayMinor: 100,
    bigMinor: 0,
    partial: false,
  });
  expect(trends.months[1].spentMinor).toBe(0);
  expect(trends.months.at(-1)).toEqual({
    month: "2026-10",
    spentMinor: 320,
    everydayMinor: 320,
    bigMinor: 0,
    partial: true,
  });
  for (const month of trends.months)
    expect(month.everydayMinor + month.bigMinor).toBe(month.spentMinor);
  expect(rows).toEqual(original);
});

test("Trends clamps to the earliest Transaction month and handles an empty record or an old earliest month", () => {
  const rows = [
    transaction("2026-08-31T17:00:00Z", 10),
    transaction("2026-10-01T00:00:00+07:00", 20),
  ];
  expect(summarizeTrends(rows, payees, "2026-10-09").months.map(({ month }) => month)).toEqual([
    "2026-09",
    "2026-10",
  ]);
  expect(summarizeTrends([], payees, "2026-10-09")).toEqual({
    today: "2026-10-09",
    months: [],
    groups: [],
  });
  expect(summarizeTrends([], payees, "2026-10-09", "2024-01").months).toHaveLength(12);
  expect(summarizeTrends(rows, payees, "2026-10-31").months.at(-1)?.partial).toBe(true);
});

test("Trends usual on the last day uses full Group Spent, nets credits, counts zeroes, and puts Not grouped last", () => {
  const rows = [
    transaction("2026-03-01T00:00:00+07:00", 999, "Fictional cafe"),
    transaction("2026-07-31T23:59:59.999+07:00", 101, "Fictional cafe"),
    transaction("2026-08-01T00:00:00+07:00", 100, "Fictional rent"),
    transaction("2026-08-31T23:59:59.999+07:00", 301, "Fictional cafe"),
    transaction("2026-08-31T23:59:59.999+07:00", 100, "Fictional cafe", { direction: "credit" }),
    transaction("2026-09-01T00:00:00+07:00", 999, "Fictional account"),
    transaction("2026-09-01T00:00:00+07:00", 999, "Fictional foreign", { currency: "USD" }),
    transaction("2026-10-01T00:00:00+07:00", 200, "Fictional cafe"),
    transaction("2026-10-01T00:00:00+07:00", 50),
  ];
  const map = new Map<string, GroupId>([
    ["FICTIONAL CAFE", "food"],
    ["FICTIONAL RENT", "rent"],
    ["FICTIONAL ACCOUNT", "own"],
    ["FICTIONAL FOREIGN", "travel"],
  ]);
  const trends = summarizeTrends(rows, map, "2026-10-31");
  expect(trends.groups.map(({ group }) => group)).toEqual(["food", "rent", null]);
  expect(trends.groups[0]).toMatchObject({ amountMinor: 200, usualMinor: 101 });
  expect(trends.groups[1]).toMatchObject({ amountMinor: 0, usualMinor: 0 });
  expect(trends.groups[2]).toMatchObject({ amountMinor: 50, usualMinor: 0 });
  expect(trends.groups.every(({ months }) => months.length === trends.months.length)).toBe(true);
  const even = summarizeTrends(
    [...rows, transaction("2026-06-01T00:00:00+07:00", 300, "Fictional cafe")],
    map,
    "2026-10-31",
  );
  expect(even.groups[0].usualMinor).toBe(151);
});

test("Trends usual compares the same days of prior months while past bars keep full Group Spent", () => {
  const rows = [
    transaction("2026-03-01T00:00:00+07:00", 99999, "Fictional cafe"),
    ...["07", "08", "09"].flatMap((month, index) => [
      transaction(`2026-${month}-01T00:00:00+07:00`, (index + 1) * 100, "Fictional cafe"),
      transaction(`2026-${month}-09T23:59:59.999+07:00`, (index + 1) * 10, "Fictional cafe", {
        direction: "credit",
      }),
      transaction(`2026-${month}-20T00:00:00+07:00`, (index + 1) * 1000, "Fictional cafe"),
    ]),
    transaction("2026-10-09T23:59:59.999+07:00", 276, "Fictional cafe"),
  ];
  const original = structuredClone(rows);
  const map = new Map<string, GroupId>([["FICTIONAL CAFE", "food"]]);
  const trends = summarizeTrends(rows, map, "2026-10-09");
  expect(trends.groups[0]).toMatchObject({ group: "food", amountMinor: 276, usualMinor: 180 });
  expect(trends.groups[0].months.slice(-4)).toEqual([1090, 2180, 3270, 276]);
  expect(trends.groups[0].usualMinor).toBe(summarizeMonth(rows, map, "2026-10", 9).normalMinor);
  expect(rows).toEqual(original);
});

test.each([
  ["2026", "2025", "28"],
  ["2024", "2023", "29"],
])(
  "Trends caps a partial March comparison at February %s's last day",
  (year, previousYear, lastDay) => {
    const rows = [
      transaction(`${previousYear}-12-30T00:00:00+07:00`, 300),
      transaction(`${previousYear}-12-31T23:59:59.999+07:00`, 3000),
      transaction(`${year}-01-30T00:00:00+07:00`, 100),
      transaction(`${year}-01-31T23:59:59.999+07:00`, 1000),
      transaction(`${year}-02-${lastDay}T23:59:59.999+07:00`, 200),
    ];
    const partial = summarizeTrends(rows, payees, `${year}-03-30`);
    expect(partial.groups[0].usualMinor).toBe(200);
    expect(partial.groups[0].usualMinor).toBe(
      summarizeMonth(rows, payees, `${year}-03`, 30).normalMinor,
    );
    const complete = summarizeTrends(rows, payees, `${year}-03-31`);
    expect(complete.groups[0].usualMinor).toBe(1100);
    expect(complete.groups[0].months.slice(-4)).toEqual([3300, 1100, 200, 0]);
  },
);

test("Trends on February's last day compares full prior months, including their later days", () => {
  const rows = [
    transaction("2025-11-27T00:00:00+07:00", 10),
    transaction("2025-11-30T23:59:59.999+07:00", 100),
    transaction("2025-12-27T00:00:00+07:00", 20),
    transaction("2025-12-31T23:59:59.999+07:00", 200),
    transaction("2026-01-27T00:00:00+07:00", 30),
    transaction("2026-01-31T23:59:59.999+07:00", 300),
  ];
  expect(summarizeTrends(rows, payees, "2026-02-27").groups[0].usualMinor).toBe(20);
  const complete = summarizeTrends(rows, payees, "2026-02-28");
  expect(complete.groups[0].usualMinor).toBe(220);
  expect(complete.groups[0].months.slice(-4)).toEqual([110, 220, 330, 0]);
  expect(complete.groups[0].usualMinor).toBe(summarizeMonth(rows, payees, "2026-02").normalMinor);
});

test("Trends usual includes the last millisecond of the Jakarta cut day and excludes the next day", () => {
  const rows = ["07", "08", "09"].flatMap((month, index) => [
    transaction(`2026-${month}-09T16:59:59.999Z`, (index + 1) * 100),
    transaction(`2026-${month}-09T17:00:00Z`, 99999),
  ]);
  const trends = summarizeTrends(rows, payees, "2026-10-09");
  expect(trends.groups[0].usualMinor).toBe(200);
  expect(trends.groups[0].months.slice(-4)).toEqual([100099, 100199, 100299, 0]);
  expect(trends.groups[0].usualMinor).toBe(summarizeMonth(rows, payees, "2026-10", 9).normalMinor);
});

test("Trends counts prior months with Transactions after the cut day even when their same-day Spent is zero", () => {
  const rows = ["07", "08", "09"].map((month) =>
    transaction(`2026-${month}-20T00:00:00+07:00`, 100),
  );
  expect(summarizeTrends(rows, payees, "2026-10-09").groups[0].usualMinor).toBe(0);
});

test("Trends Group Spent stays whole when the threshold changes Everyday history", () => {
  const rows = ["07", "08", "09"].flatMap((month, index) => [
    transaction(`2026-${month}-01T00:00:00+07:00`, (index + 1) * 100, "Fictional rent"),
    transaction(`2026-${month}-09T23:59:59.999+07:00`, 10, "Fictional rent", {
      direction: "credit",
    }),
    transaction(`2026-${month}-10T00:00:00+07:00`, 99999, "Fictional rent"),
  ]);
  const map = new Map<string, GroupId>([["FICTIONAL RENT", "rent"]]);
  expect(summarizeTrends(rows, map, "2026-10-09").groups[0]).toMatchObject({
    group: "rent",
    usualMinor: 190,
  });
  expect(summarizeMonth(rows, map, "2026-10", 9).normalMinor).toBe(190);
  expect(summarizeMonth(rows, map, "2026-10", 9, 100).normalMinor).toBe(-10);
  expect(summarizeTrends(rows, map, "2026-10-09", undefined, 100).groups[0].usualMinor).toBe(190);
});

test.each([0, 1])("Trends usual is null with %i qualifying months", (count) => {
  const rows = [
    ...[transaction("2026-09-01T00:00:00+07:00", 100)].slice(0, count),
    transaction("2026-10-01T00:00:00+07:00", 200),
  ];
  expect(summarizeTrends(rows, payees, "2026-10-09").groups[0]).toMatchObject({
    amountMinor: 200,
    usualMinor: null,
  });
});

test("Trends usual is null with fewer than three qualifying months", () => {
  const rows = [
    transaction("2026-08-01T00:00:00+07:00", 100),
    transaction("2026-09-01T00:00:00+07:00", 300),
    transaction("2026-10-01T00:00:00+07:00", 200),
  ];
  expect(summarizeTrends(rows, payees, "2026-10-09").groups[0]).toMatchObject({
    amountMinor: 200,
    usualMinor: null,
    months: [100, 300, 200],
  });
});

test.each([0, 1])("an end %i ms after the latest debit hides a Repeating Payment", (offset) => {
  const transactions = pair();
  const ends = new Map([
    [JSON.stringify(["FICTIONAL SERVICE", "IDR"]), transactions[0].occurredAt + offset],
  ]);
  expect(repeatingPayments(transactions, payees, asOf)).toHaveLength(1);
  expect(repeatingPayments(transactions, payees, asOf, ends)).toEqual([]);
});

test("an end before the latest debit leaves the Repeating Payment visible", () => {
  const transactions = pair();
  const key = JSON.stringify(["FICTIONAL SERVICE", "IDR"]);
  expect(
    repeatingPayments(transactions, payees, asOf, new Map([[key, transactions[0].occurredAt]])),
  ).toEqual([]);
  expect(
    repeatingPayments(transactions, payees, asOf, new Map([[key, transactions[0].occurredAt - 1]])),
  ).toEqual(repeatingPayments(transactions, payees, asOf));
});

test("a new matching debit after an end brings the Repeating Payment back", () => {
  const transactions = pair();
  const latest = transactions[0];
  const ends = new Map([[JSON.stringify(["FICTIONAL SERVICE", "IDR"]), latest.occurredAt]]);
  expect(repeatingPayments(transactions, payees, asOf, ends)).toEqual([]);
  const next = { ...latest, occurredAt: latest.occurredAt + 30 * day };
  const nextCutoff = next.occurredAt + day;
  expect(
    repeatingPayments([...transactions, { ...next, amountMinor: 101 }], payees, nextCutoff, ends),
  ).toEqual([]);
  expect(repeatingPayments([...transactions, next], payees, nextCutoff, ends)).toMatchObject([
    { name: "FICTIONAL SERVICE", currency: "IDR", lastPaidAt: next.occurredAt },
  ]);
});

test("ends apply only to the same Payee key and currency", () => {
  const transactions = [
    ...pair(),
    ...pair().map((row) => ({ ...row, currency: "USD" })),
    ...pair().map((row) => ({ ...row, counterparty: "Fictional other" })),
  ];
  const ends = new Map([[JSON.stringify(["FICTIONAL SERVICE", "IDR"]), pair()[0].occurredAt]]);
  expect(
    repeatingPayments(transactions, payees, asOf, ends).map(({ name, currency }) => ({
      name,
      currency,
    })),
  ).toEqual([
    { name: "FICTIONAL OTHER", currency: "IDR" },
    { name: "FICTIONAL SERVICE", currency: "USD" },
  ]);
  expect(ends).toEqual(
    new Map([[JSON.stringify(["FICTIONAL SERVICE", "IDR"]), pair()[0].occurredAt]]),
  );
});

test("Pace accumulates Jakarta days, excludes own and foreign rows, and falls after a refund", () => {
  const summary = summarizeMonth(
    [
      transaction("2026-09-30T16:59:59.999Z", 9999),
      transaction("2026-09-30T17:00:00Z", 200),
      transaction("2026-10-01T16:59:59.999Z", 300),
      transaction("2026-10-01T17:00:00Z", 400),
      transaction("2026-10-02T16:59:59.999Z", 1000, "Fictional refund", { direction: "credit" }),
      transaction("2026-10-02T17:00:00Z", 50),
      transaction("2026-10-03T12:00:00+07:00", 9999, "Fictional account"),
      transaction("2026-10-03T12:00:00+07:00", 9999, "Fictional account", { direction: "credit" }),
      transaction("2026-10-03T12:00:00+07:00", 9999, "Fictional foreign", { currency: "USD" }),
      transaction("2026-10-03T12:00:00+07:00", 9999, "Fictional foreign", {
        currency: "EUR",
        direction: "credit",
      }),
      transaction("2026-10-04T17:00:00Z", 9999),
    ],
    new Map([["FICTIONAL ACCOUNT", "own"]]),
    "2026-10",
    4,
  );
  expect(summary.pace).toEqual({ everydayMinor: [500, -100, -50, -50], normalMinor: null });
  expect(summary.spentMinor).toBe(-50);
  expect(summary.pace.everydayMinor.at(-1)).toBe(summary.everydayMinor);
  expect(summary.transactions).toHaveLength(9);
});

test("normal Pace takes each day's median of counted months, including months with no early Spent", () => {
  const summary = summarizeMonth(
    [
      transaction("2026-03-01T00:00:00+07:00", 99999),
      transaction("2026-07-01T00:00:00+07:00", 500),
      transaction("2026-07-02T00:00:00+07:00", 400, "Fictional refund", { direction: "credit" }),
      transaction("2026-08-01T00:00:00+07:00", 200),
      transaction("2026-08-02T00:00:00+07:00", 600),
      transaction("2026-09-01T00:00:00+07:00", 100),
      transaction("2026-09-02T00:00:00+07:00", 800),
      transaction("2026-10-01T00:00:00+07:00", 9999),
    ],
    payees,
    "2026-10",
    2,
  );
  expect(summary.pace.normalMinor).toEqual([200, ...Array(30).fill(800)]);
  expect(summary.normalMinor).toBe(800);
  expect(summary.pace.everydayMinor).toEqual([9999, 9999]);

  const withForeignMonth = summarizeMonth(
    [
      transaction("2026-07-01T00:00:00+07:00", 100),
      transaction("2026-08-01T00:00:00+07:00", 300),
      transaction("2026-09-20T00:00:00+07:00", 9999, "Fictional foreign", { currency: "USD" }),
    ],
    payees,
    "2026-10",
    2,
  );
  expect(withForeignMonth.pace.normalMinor).toEqual(Array(31).fill(100));
});

test("normal Pace nets refunds, excludes own and foreign amounts, and rounds an even median per day", () => {
  const transactions = [100, 201, 300, 400].flatMap((amount, index) => {
    const month = `2026-${String(index + 6).padStart(2, "0")}`;
    return [
      transaction(`${month}-01T00:00:00+07:00`, amount),
      transaction(`${month}-02T23:59:59.999+07:00`, 50, "Fictional refund", {
        direction: "credit",
      }),
      transaction(`${month}-03T00:00:00+07:00`, 1000),
      transaction(`${month}-01T00:00:00+07:00`, 99999, "Fictional account"),
      transaction(`${month}-01T00:00:00+07:00`, 99999, "Fictional foreign", { currency: "USD" }),
    ];
  });
  const summary = summarizeMonth(
    transactions,
    new Map([["FICTIONAL ACCOUNT", "own"]]),
    "2026-10",
    2,
  );
  expect(summary.pace.normalMinor).toEqual([251, 201, ...Array(29).fill(1201)]);
  expect(summary.normalMinor).toBe(201);
});

test.each([undefined, 28, 31])(
  "February's last shown day (%s) compares each prior month in full",
  (throughDay) => {
    const transactions = [
      transaction("2025-11-27T00:00:00+07:00", 10),
      transaction("2025-11-30T23:59:59.999+07:00", 100),
      transaction("2025-12-27T00:00:00+07:00", 20),
      transaction("2025-12-31T23:59:59.999+07:00", 200),
      transaction("2026-01-27T00:00:00+07:00", 30),
      transaction("2026-01-31T23:59:59.999+07:00", 300),
      transaction("2026-02-28T23:59:59.999+07:00", 400),
      transaction("2026-03-01T00:00:00+07:00", 99999),
    ];
    const summary = summarizeMonth(transactions, payees, "2026-02", throughDay);
    expect(summary.pace.everydayMinor).toEqual([...Array(27).fill(0), 400]);
    expect(summary.pace.normalMinor).toEqual([...Array(26).fill(0), 20, 220]);
    expect(summary.normalMinor).toBe(220);
    expect(summary.normalMinor).toBe(summary.pace.normalMinor?.at(-1));
    expect(summarizeMonth(transactions, payees, "2026-02", 27).normalMinor).toBe(20);
  },
);

test.each([
  ["2026-10", 2, 2],
  ["2026-10", undefined, 31],
  ["2026-09", undefined, 30],
  ["2024-02", 31, 29],
] as const)(
  "summary values equal Pace on the last shown day of %s (through %s)",
  (month, throughDay, length) => {
    const transactions = [0, 1, 2, 3].map((offset) => {
      const date = new Date(`${month}-01T00:00:00Z`);
      date.setUTCMonth(date.getUTCMonth() - offset);
      return transaction(`${date.toISOString().slice(0, 7)}-01T00:00:00+07:00`, 100 + offset * 100);
    });
    const summary = summarizeMonth(transactions, payees, month, throughDay);
    expect(summary.pace.everydayMinor).toHaveLength(length);
    expect(summary.normalMinor).toBe(summary.pace.normalMinor?.[length - 1]);
    expect(summary.everydayMinor).toBe(summary.pace.everydayMinor[length - 1]);
  },
);

test("normal Pace is null with fewer than three counted months", () => {
  const summary = summarizeMonth(
    [transaction("2026-08-01T00:00:00+07:00"), transaction("2026-09-01T00:00:00+07:00")],
    payees,
    "2026-10",
    2,
  );
  expect(summary.pace.normalMinor).toBeNull();
  expect(summary.normalMinor).toBeNull();
});

test.each([
  [24, false],
  [25, true],
  [38, true],
  [39, false],
] as const)("Repeating debit interval %i days matches: %s", (interval, matches) => {
  expect(repeatingPayments(pair(interval), payees, asOf)).toHaveLength(matches ? 1 : 0);
});

test.each([25 * day - 1, 38 * day + 1])(
  "Repeating debit interval %i ms lies outside the elapsed limits",
  (interval) => {
    expect(
      repeatingPayments(
        [transaction(asOf - day), transaction(asOf - day - interval)],
        payees,
        asOf,
      ),
    ).toEqual([]);
  },
);

test.each([
  [45, true],
  [46, false],
] as const)("a latest debit %i days before asOf matches: %s", (age, matches) => {
  expect(repeatingPayments(pair(30, age), payees, asOf)).toHaveLength(matches ? 1 : 0);
});

test("a latest debit one millisecond older than 45 days fails", () => {
  expect(
    repeatingPayments(
      pair(30, 45).map((row) => ({ ...row, occurredAt: row.occurredAt - 1 })),
      payees,
      asOf,
    ),
  ).toEqual([]);
});

test("a different latest amount and an intervening different debit each break the match", () => {
  const [latest, previous] = pair();
  expect(repeatingPayments([{ ...latest, amountMinor: 101 }, previous], payees, asOf)).toEqual([]);
  expect(
    repeatingPayments([previous, latest, transaction(asOf - 15 * day, 101)], payees, asOf),
  ).toEqual([]);
  expect(repeatingPayments([latest], payees, asOf)).toEqual([]);
});

test.each(["own", "food", "groceries", "transport", "shopping", "wallets"] as const)(
  "Repeating skips Group %s",
  (group) => {
    expect(repeatingPayments(pair(), new Map([["FICTIONAL SERVICE", group]]), asOf)).toEqual([]);
  },
);

test("ungrouped Payees and every other Group count with the latest counterparty spelling", () => {
  const transactions = pair().map((row, index) => ({
    ...row,
    counterparty: index === 0 ? " FICTIONAL   SERVICE " : "Fictional service",
  }));
  const expected = {
    name: "FICTIONAL SERVICE",
    counterparty: " FICTIONAL   SERVICE ",
    group: null,
    currency: "IDR",
    amountMinor: 100,
    lastPaidAt: asOf - 2 * day,
    nextDate: "2026-10-30",
  };
  expect(repeatingPayments(transactions, payees, asOf)).toEqual([expected]);
  for (const { id } of groups.filter(
    ({ id }) =>
      !["own", "food", "groceries", "transport", "shopping", "wallets", "entertainment"].includes(
        id,
      ),
  ))
    expect(repeatingPayments(transactions, new Map([["FICTIONAL SERVICE", id]]), asOf)).toEqual([
      { ...expected, group: id },
    ]);
});

test("currencies stay separate for a Payee and cannot supply each other's preceding debit", () => {
  const transactions = ["IDR", "USD", "EUR"].flatMap((currency, index) =>
    pair().map((row) => ({ ...row, currency, amountMinor: (index + 1) * 100 })),
  );
  const repeating = repeatingPayments(transactions, payees, asOf);
  expect(repeating.map(({ currency, amountMinor }) => ({ currency, amountMinor }))).toEqual([
    { currency: "IDR", amountMinor: 100 },
    { currency: "USD", amountMinor: 200 },
    { currency: "EUR", amountMinor: 300 },
  ]);
  const [latest, previous] = pair();
  expect(repeatingPayments([latest, { ...previous, currency: "USD" }], payees, asOf)).toEqual([]);
});

test("credits do not interrupt the latest debit pair, and debits at or after asOf do not count", () => {
  const transactions = [
    ...pair(),
    transaction(asOf - day, 9999, "Fictional service", { direction: "credit" }),
    transaction(asOf - 15 * day, 9999, "Fictional service", { direction: "credit" }),
    transaction(asOf, 9999),
    transaction(asOf + day, 9999),
  ];
  expect(repeatingPayments(transactions, payees, asOf)).toEqual(
    repeatingPayments(pair(), payees, asOf),
  );
  expect(
    repeatingPayments(
      pair().map((row) => ({ ...row, direction: "credit" as const })),
      payees,
      asOf,
    ),
  ).toEqual([]);
});

test.each([
  ["2026-01-30T17:00:00Z", "2026-02-28"],
  ["2024-01-31T12:00:00+07:00", "2024-02-29"],
  ["2026-03-31T12:00:00+07:00", "2026-04-30"],
  ["2025-12-31T12:00:00+07:00", "2026-01-31"],
])("nextDate advances Jakarta date %s one calendar month to %s", (date, nextDate) => {
  const latest = transaction(date);
  expect(
    repeatingPayments(
      [latest, { ...latest, occurredAt: latest.occurredAt - 30 * day }],
      payees,
      latest.occurredAt + day,
    )[0].nextDate,
  ).toBe(nextDate);
});

test("Repeating sorts by nextDate then Payee name without mutating the inputs", () => {
  const transactions = [
    ...pair(30, 2).map((row) => ({ ...row, counterparty: "Fictional Zebra" })),
    ...pair(30, 1).map((row) => ({ ...row, counterparty: "Fictional Early" })),
    ...pair(30, 2).map((row) => ({ ...row, counterparty: "Fictional Alpha" })),
  ];
  const original = structuredClone(transactions);
  transactions.forEach(Object.freeze);
  Object.freeze(transactions);
  expect(
    repeatingPayments(transactions, payees, asOf).map(({ name, nextDate }) => ({ name, nextDate })),
  ).toEqual([
    { name: "FICTIONAL ALPHA", nextDate: "2026-10-30" },
    { name: "FICTIONAL ZEBRA", nextDate: "2026-10-30" },
    { name: "FICTIONAL EARLY", nextDate: "2026-11-01" },
  ]);
  expect(transactions).toEqual(original);
  expect(payees.size).toBe(0);
});

test("monthEnd uses an exclusive Jakarta cutoff and caps throughDay at the month's length", () => {
  expect(monthEnd("2026-10", 2)).toBe(Date.parse("2026-10-03T00:00:00+07:00"));
  expect(monthEnd("2026-02", 31)).toBe(Date.parse("2026-03-01T00:00:00+07:00"));
});

test.each([
  ["2026", "2025", "28"],
  ["2024", "2023", "29"],
])("Against throughDay 31 in February %s uses full prior months", (year, previousYear, lastDay) => {
  const rows = [
    transaction(`${previousYear}-11-30T23:59:59.999+07:00`, 100),
    transaction(`${previousYear}-12-31T23:59:59.999+07:00`, 300),
    transaction(`${year}-01-31T23:59:59.999+07:00`, 500),
    transaction(`${year}-02-${lastDay}T23:59:59.999+07:00`, 700),
    transaction(`${year}-03-01T00:00:00+07:00`, 99999),
    transaction(`${year}-03-03T00:00:00+07:00`, 99999),
  ];
  const expected = [{ group: null, amountMinor: 700, usualMinor: 300 }];
  expect(groupsAgainstUsual(rows, payees, `${year}-02`, 31)).toEqual(expected);
  expect(groupsAgainstUsual(rows, payees, `${year}-02`)).toEqual(expected);
});
