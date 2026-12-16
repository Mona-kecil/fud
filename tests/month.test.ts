import { expect, test } from "vitest";
import { formatUnsignedAmount } from "../app/money";
import {
  daysFor,
  displayName,
  monthQueryArgs,
  payeesFor,
  shownMonth,
  shiftMonth,
  type MonthTransaction,
} from "../app/month";
import { paceDayAt, paceDayForKey, paceScale } from "../app/pace";
import type { GroupId } from "../domain/groups";
import { resolveCategories } from "../domain/groupSuggestion";
import { monthOverview } from "../domain/monthOverview";

const rows: MonthTransaction[] = [
  {
    _id: "3",
    _creationTime: Date.parse("2026-10-03T12:00:00+07:00"),
    counterparty: " Fictional   cafe ",
    amountMinor: 10000,
    currency: "IDR",
    direction: "debit",
    occurredAt: Date.parse("2026-10-02T00:30:00+07:00"),
    group: null,
  },
  {
    _id: "2",
    _creationTime: Date.parse("2026-10-02T12:00:00+07:00"),
    counterparty: "Fictional cafe",
    amountMinor: 2000,
    currency: "IDR",
    direction: "credit",
    occurredAt: Date.parse("2026-10-01T23:30:00+07:00"),
    group: null,
  },
  {
    _id: "1",
    _creationTime: Date.parse("2026-10-02T12:00:00+07:00"),
    counterparty: "Fictional account",
    amountMinor: 90000,
    currency: "IDR",
    direction: "debit",
    occurredAt: Date.parse("2026-10-01T12:30:00+07:00"),
    group: "own",
  },
  {
    _id: "0",
    _creationTime: Date.parse("2026-10-01T12:00:00+07:00"),
    counterparty: "Fictional foreign",
    amountMinor: 1000,
    currency: "USD",
    direction: "debit",
    occurredAt: Date.parse("2026-10-01T01:30:00+07:00"),
    group: "food",
  },
];

test("pointer scrubbing snaps and clamps days across chart sizes, including future normal days", () => {
  expect(paceDayAt(100, 100, 360, 31)).toBe(1);
  expect(paceDayAt(280, 100, 360, 31)).toBe(16);
  expect(paceDayAt(284, 100, 360, 31)).toBe(16);
  expect(paceDayAt(287, 100, 360, 31)).toBe(17);
  expect(paceDayAt(460, 100, 360, 31)).toBe(31);
  expect(paceDayAt(0, 100, 360, 31)).toBe(1);
  expect(paceDayAt(9999, 100, 360, 31)).toBe(31);
  expect(paceDayAt(180, 0, 360, 30)).toBe(16);
  expect(paceDayAt(360, 0, 720, 31)).toBe(16);
});

test("keyboard scrubbing moves, clamps, and reaches both ends of the month", () => {
  expect(paceDayForKey("ArrowLeft", 2, 31)).toBe(1);
  expect(paceDayForKey("ArrowRight", 2, 31)).toBe(3);
  expect(paceDayForKey("ArrowDown", 2, 31)).toBe(1);
  expect(paceDayForKey("ArrowUp", 2, 31)).toBe(3);
  expect(paceDayForKey("ArrowLeft", 1, 31)).toBe(1);
  expect(paceDayForKey("ArrowRight", 31, 31)).toBe(31);
  expect(paceDayForKey("Home", 16, 31)).toBe(1);
  expect(paceDayForKey("End", 16, 31)).toBe(31);
  expect(paceDayForKey("Tab", 16, 31)).toBeNull();
});

test.each([
  ["", ""],
  [" \t\n ", ""],
  ["NASI GORENG BANG EMBUN", "Nasi Goreng Bang Embun"],
  [" \t WARUNG   KHAYAL\n EMBUN \r", "Warung Khayal Embun"],
  ["Cash withdrawal", "Cash withdrawal"],
  ["Grab* A-FAKE1234CODE", "Grab"],
  ["GRAB* FAKE5678", "Grab"],
  [" grab*A-x ", "Grab"],
  ["GRABBIT CAFE", "Grabbit Cafe"],
  [" \tPT   Warung\nKHAYAL ", "PT Warung KHAYAL"],
  ["WARUNG CAFé", "WARUNG CAFé"],
  ["PT WARUNG KHAYAL / WARUNG KHAYAL", "PT Warung Khayal / Warung Khayal"],
  ["WARUNG/KHAYAL", "Warung/Khayal"],
  ["WARUNG-KHAYAL", "Warung-Khayal"],
  ["WARUNG&KHAYAL", "Warung&Khayal"],
  ["WARUNG.KHAYAL", "Warung.khayal"],
  ["TOKO KHAYAL.COM", "Toko Khayal.com"],
  ["WARUNG(KHAYAL)EMBUN", "Warung(Khayal)Embun"],
  ["WARUNG'KHAYAL", "Warung'khayal"],
  ["EMBUN'S CAFE", "Embun's Cafe"],
  ["WARUNG//--&&..((''KHAYAL))", "Warung//--&&..((''khayal))"],
  ["WARUNG A702 SKA3", "Warung A702 SKA3"],
  ["WARUNG JKT MRT XYZ", "Warung JKT MRT XYZ"],
  [
    "PT CV TBK UD QRIS BCA BNI BRI BSI ATM KFC RS RSIA RSPI SPBU PLN BPJS DKI UNIV IDM KHAYAL",
    "PT CV TBK UD QRIS BCA BNI BRI BSI ATM KFC RS RSIA RSPI SPBU PLN BPJS DKI UNIV IDM Khayal",
  ],
])("displayName(%j) returns %j", (counterparty, expected) => {
  expect(displayName(counterparty)).toBe(expected);
});

test("URL months default to Jakarta's current month and reject malformed or future values", () => {
  expect([null, "bad", "2026-13", "2026-11"].map((month) => shownMonth(month, "2026-10"))).toEqual([
    "2026-10",
    "2026-10",
    "2026-10",
    "2026-10",
  ]);
  expect(shownMonth("2026-09", "2026-10")).toBe("2026-09");
  expect(shiftMonth("2026-01", -1)).toBe("2025-12");
  expect(shiftMonth("2025-12", 1)).toBe("2026-01");
  expect(monthQueryArgs("2026-10", "2026-10-02")).toEqual({ month: "2026-10", throughDay: 2 });
  expect(monthQueryArgs("2026-09", "2026-10-02")).toEqual({ month: "2026-09" });
});

test("day headers use Jakarta days and each day's net Spent, including a Group filter", () => {
  expect(daysFor(rows)).toEqual([
    { date: "2026-10-02", amountMinor: 10000, transactions: [rows[0]] },
    { date: "2026-10-01", amountMinor: -2000, transactions: rows.slice(1) },
  ]);
  expect(daysFor(rows, null)).toEqual([
    { date: "2026-10-02", amountMinor: 10000, transactions: [rows[0]] },
    { date: "2026-10-01", amountMinor: -2000, transactions: [rows[1]] },
  ]);
  expect(daysFor(rows, "own")).toEqual([
    { date: "2026-10-01", amountMinor: 0, transactions: [rows[2]] },
  ]);
});

test("the monthly report orders distinct Payees by net month amount and keeps foreign amounts apart", () => {
  expect(payeesFor(rows)).toEqual([
    {
      name: "FICTIONAL ACCOUNT",
      counterparty: "Fictional account",
      amountMinor: 90000,
      otherAmounts: [],
      group: "own",
    },
    {
      name: "FICTIONAL CAFE",
      counterparty: " Fictional   cafe ",
      amountMinor: 8000,
      otherAmounts: [],
      group: null,
    },
    {
      name: "FICTIONAL FOREIGN",
      counterparty: "Fictional foreign",
      amountMinor: 0,
      otherAmounts: [{ currency: "USD", amountMinor: 1000 }],
      group: "food",
    },
  ]);
});

test("each Payee keeps the first counterparty spelling encountered in the month's Transactions", () => {
  const transactions = [
    { ...rows[0], counterparty: "Fictional cafe" },
    { ...rows[1], counterparty: " FICTIONAL   CAFE " },
  ];
  const payees = payeesFor(transactions);
  expect(payees).toEqual([
    {
      name: "FICTIONAL CAFE",
      counterparty: "Fictional cafe",
      amountMinor: 8000,
      otherAmounts: [],
      group: null,
    },
  ]);
  expect(payeesFor(transactions.toReversed())[0].counterparty).toBe(" FICTIONAL   CAFE ");
});

test("unsigned formatting reads hundredths and omits a sign for negative Spent", () => {
  expect(formatUnsignedAmount(-3300000)).toBe("Rp 33.000");
  expect(formatUnsignedAmount(1250, "USD")).toBe("US$12,50");
});

test("Pace uses one scale for both series and keeps zero and negative amounts finite", () => {
  const y = paceScale([100, -100, 200, 400], 0, 144);
  expect(y(-100)).toBeGreaterThan(y(0));
  expect(y(100)).toBeLessThan(y(0));
  expect(y(400)).toBeLessThan(y(200));
  expect(y(-100)).toBe(144);
  expect(y(400)).toBeGreaterThan(0);
  expect(Number.isFinite(paceScale([0, 0], 0, 144)(0))).toBe(true);
});

test("Grab charges keep one Payee key, first spelling, and net amount in the report", () => {
  const payees = payeesFor([
    { ...rows[0], counterparty: "Grab* A-FICTFIRST" },
    { ...rows[1], counterparty: "GRAB* FICTSECOND" },
  ]);
  expect(payees).toEqual([
    {
      name: "GRAB",
      counterparty: "Grab* A-FICTFIRST",
      amountMinor: 8000,
      otherAmounts: [],
      group: null,
    },
  ]);
});

test("the month lists only suggestions the Owner still has to accept", () => {
  const listed = ["Jumpstart", "Kopi Senja", "Saved Shop"].map((counterparty, i) => ({
    ...rows[0],
    _id: `suggestion-${i}`,
    emailId: null,
    parserId: "fixture",
    counterparty,
    group: null,
  }));
  const saved = new Map<string, GroupId>([["SAVED SHOP", "bills"]]);
  const hints = {
    confirmed: new Set<string>(),
    automatic: new Map<string, GroupId>(),
    suggested: new Map<string, GroupId>([
      ["JUMPSTART", "food"],
      ["KOPI SENJA", "shopping"],
      ["SAVED SHOP", "food"],
    ]),
  };
  const { suggestions } = monthOverview(
    listed,
    { month: "2026-10" },
    resolveCategories(listed, saved, hints),
    new Map(),
  );
  expect(suggestions).toEqual([{ name: "JUMPSTART", group: "food" }]);
});
