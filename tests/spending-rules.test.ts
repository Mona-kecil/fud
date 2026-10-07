import { expect, test } from "vitest";
import { groups, type GroupId } from "../convex/groups";
import { monthEnd, repeatingPayments, summarizeMonth } from "../convex/spendingRules";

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
  expect(summary.pace).toEqual({ spentMinor: [500, -100, -50, -50], normalMinor: null });
  expect(summary.spentMinor).toBe(-50);
  expect(summary.pace.spentMinor.at(-1)).toBe(summary.spentMinor);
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
  expect(summary.pace.spentMinor).toEqual([9999, 9999]);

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
    expect(summary.pace.spentMinor).toEqual([...Array(27).fill(0), 400]);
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
    expect(summary.pace.spentMinor).toHaveLength(length);
    expect(summary.normalMinor).toBe(summary.pace.normalMinor?.[length - 1]);
    expect(summary.spentMinor).toBe(summary.pace.spentMinor[length - 1]);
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
    ({ id }) => !["own", "food", "groceries", "transport", "shopping", "wallets"].includes(id),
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
