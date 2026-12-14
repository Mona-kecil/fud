import { answerSpending, questions } from "../app/spendingAnswers";
import { expect, test } from "vitest";
import { dailyMood, journalFor } from "../app/daily";
import type { MonthTransaction } from "../app/month";
import { compareSpending } from "../domain/spendingSummary";

function payment(
  _id: string,
  occurredAt: string,
  fields: Partial<MonthTransaction> = {},
): MonthTransaction {
  return {
    _id,
    counterparty: "Fictional market",
    _creationTime: 0,
    occurredAt: Date.parse(occurredAt),
    amountMinor: 100_000,
    currency: "IDR",
    direction: "debit",
    group: "groceries",
    ...fields,
  };
}

test("the daily view counts net Spent across Jakarta midnight and keeps excluded rows visible", () => {
  const tonight = "2026-10-08T17:00:00Z";
  const rows = [
    payment("big", tonight, { amountMinor: 100_000_000 }),
    payment("back", tonight, { direction: "credit" }),
    payment("other", tonight, { currency: "USD" }),
    payment("moved", tonight, { group: "own" }),
    payment("previous", "2026-10-08T16:59:59Z", { direction: "credit" }),
  ];
  const { days, today } = journalFor(rows, "2026-10-09");
  expect(days.map((day) => day.amountMinor)).toEqual([99_900_000, -100_000]);
  expect(today.date).toBe("2026-10-09");
  expect(today.transactions).toEqual(rows.slice(0, 4));
});

test("the first days of a month do not imply spending on unloaded dates", () => {
  expect(journalFor([], "2026-01-01").today).toEqual({
    date: "2026-01-01",
    amountMinor: 0,
    transactions: [],
  });
  expect(journalFor([], "2028-02-29").today.date).toBe("2028-02-29");
});

test("the mascot responds to new payments, quiet days and meaningful differences from usual", () => {
  const { today } = journalFor([payment("new", "2026-10-09T10:00:00+07:00")], "2026-10-09");
  const seen = new Set<string>();
  expect(dailyMood(today, new Set(["new"]), 0, null)).toBe("new");
  expect(dailyMood(journalFor([], "2026-10-08").today, seen, 8_000_000, 1_000_000)).toBe("quiet");
  expect(dailyMood(today, seen, 8_000_000, null)).toBe("active");
  expect(dailyMood(today, seen, 8_000_000, 0)).toBe("active");
  expect(dailyMood(today, seen, 8_000_000, 7_000_000)).toBe("usual");
  expect(dailyMood(today, seen, 8_000_000, 1_000_000)).toBe("above");
});

test("comparing calendar periods handles leap day, Jakarta cutoffs and missing imports", () => {
  const entries = [
    payment("too early", "2028-02-28T16:59:59Z"),
    payment("previous", "2028-02-28T17:00:00Z", { group: "food" }),
    payment("today", "2028-02-29T17:00:00Z", { amountMinor: 420000 }),
    payment("back", "2028-03-01T16:59:59Z", { direction: "credit" }),
    payment("foreign", "2028-03-01T08:00:00Z", { currency: "USD" }),
    payment("transfer", "2028-03-01T08:00:00Z", { group: "own" }),
    payment("too late", "2028-03-01T17:00:00Z"),
  ];
  expect(compareSpending(entries, "2028-03-01", 1)).toMatchObject({
    previous: { from: "2028-02-29", before: "2028-03-01", count: 1, spentMinor: 100000 },
    current: { from: "2028-03-01", before: "2028-03-02", count: 2, spentMinor: 320000 },
    deltaMinor: 220000,
    changes: [
      { group: "groceries", deltaMinor: 320000 },
      { group: "food", deltaMinor: -100000 },
    ],
  });
  expect(compareSpending(entries.slice(2), "2028-03-01", 1)).toMatchObject({
    deltaMinor: null,
    changes: [],
  });
});

test("each suggested question answers from the loaded month without a model", () => {
  const rows = [
    payment("a", "2026-10-13T12:00:00+07:00", { group: "food" }),
    payment("b", "2026-10-02T12:00:00+07:00", { direction: "credit", group: "food" }),
  ];
  const data = { transactions: rows, spentMinor: 0, usualSpentMinor: null, rules: undefined };
  for (const { id } of questions)
    expect(answerSpending(id, data, "2026-10-14", () => "Makan").text).toMatch(/\S/);
  expect(answerSpending("yesterday", data, "2026-10-14", () => "Makan").text).toContain("13 Okt");
  expect(answerSpending("refund", data, "2026-10-14", () => "Makan").transactions).toEqual([
    rows[1],
  ]);
});

test("incoming money stays visible without offsetting spending", () => {
  const date = "2026-10-09T10:00:00+07:00";
  const rows = [
    payment("bill", date),
    payment("incoming", date, {
      incoming: true,
      direction: "credit",
      amountMinor: 5000000,
      counterparty: "Terry",
    }),
  ];
  const { today } = journalFor(rows, "2026-10-09");
  expect(today.amountMinor).toBe(100000);
  expect(today.transactions).toHaveLength(2);
});

test("the headline and day subtotals include payments outside the visible rows", () => {
  const date = "2026-10-09";
  const { today, days } = journalFor([payment("new", date), payment("old", "2026-10-08")], date, [
    { date, spentMinor: 9000000 },
    { date: "2026-10-08", spentMinor: -56000 },
  ]);
  expect(today.amountMinor).toBe(9000000);
  expect(days[1].amountMinor).toBe(-56000);
});
