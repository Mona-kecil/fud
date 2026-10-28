import { expect, test } from "vitest";
import { formatUnsignedAmount } from "../app/money";
import {
  daysFor,
  displayName,
  emptySheet,
  monthQueryArgs,
  payeesFor,
  sheetReducer,
  shownMonth,
  shiftMonth,
  type MonthTransaction,
} from "../app/month";
import { paceDayAt, paceDayForKey, paceScale } from "../app/pace";

const rows: MonthTransaction[] = [
  {
    _id: "3",
    _creationTime: Date.parse("2026-10-03T12:00:00+07:00"),
    counterparty: " Fictional   cafe ",
    amountMinor: 10000,
    currency: "IDR",
    direction: "debit",
    occurredAt: Date.parse("2026-10-02T00:30:00+07:00"),
    big: false,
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
    big: false,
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
    big: false,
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
    big: false,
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

test("the sheet orders distinct Payees by net month amount and keeps foreign amounts apart", () => {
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
  expect(sheetReducer(emptySheet, { type: "open", payees, remove: false }).payees).toEqual(payees);
});

test("the sheet advances before either save settles and retains failed saves after the final step", () => {
  const payees = payeesFor(rows).slice(0, 2);
  let state = sheetReducer(emptySheet, { type: "open", payees, remove: false });
  const save = {
    name: payees[0].name,
    counterparty: payees[0].counterparty,
    group: "food" as const,
    request: 1,
  };
  state = sheetReducer(state, { type: "save", save, advance: true });
  expect(state).toEqual({
    open: true,
    hadFailure: false,
    payees,
    index: 1,
    remove: false,
    pending: [save],
    errors: [],
    latest: { [save.name]: 1 },
    requests: [1],
  });
  const second = {
    name: payees[1].name,
    counterparty: payees[1].counterparty,
    group: "shopping" as const,
    request: 2,
  };
  state = sheetReducer(state, { type: "save", save: second, advance: true });
  expect(state.index).toBe(2);
  expect(state.pending).toEqual([save, second]);
  state = sheetReducer(state, { type: "settled", request: 2, failed: false });
  state = sheetReducer(state, { type: "settled", request: 1, failed: true });
  expect(state).toEqual({
    open: true,
    hadFailure: true,
    payees,
    index: 2,
    remove: false,
    pending: [],
    errors: [save],
    latest: { [save.name]: 1, [second.name]: 2 },
    requests: [1, 2],
  });
  const retry = { ...save, request: 3 };
  state = sheetReducer(state, { type: "save", save: retry, advance: false });
  expect(state.index).toBe(2);
  expect(state.errors).toEqual([]);
  expect(state.open).toBe(true);
  expect(sheetReducer(state, { type: "settled", request: 3, failed: false })).toEqual({
    open: false,
    hadFailure: true,
    payees,
    index: 2,
    remove: false,
    pending: [],
    errors: [],
    latest: { [save.name]: 3, [second.name]: 2 },
    requests: [1, 2, 3],
  });
});

test("an old failure cannot replace a later successful choice; removing a Group follows the same queue", () => {
  const payees = payeesFor(rows).slice(0, 1);
  let state = sheetReducer(emptySheet, { type: "open", payees, remove: true });
  state = sheetReducer(state, {
    type: "save",
    save: { name: payees[0].name, counterparty: payees[0].counterparty, group: "food", request: 1 },
    advance: true,
  });
  state = sheetReducer(state, { type: "open", payees, remove: true });
  state = sheetReducer(state, {
    type: "save",
    save: { name: payees[0].name, counterparty: payees[0].counterparty, group: null, request: 2 },
    advance: true,
  });
  state = sheetReducer(state, { type: "settled", request: 2, failed: false });
  state = sheetReducer(state, { type: "settled", request: 1, failed: true });
  expect(state.pending).toEqual([]);
  expect(state.errors).toEqual([]);
  expect(state.index).toBe(0);
  expect(state.open).toBe(false);
});

test.each(["food", null] as const)(
  "a single-payee pick (%s) waits for success, then closes without an end screen",
  (group) => {
    const payees = payeesFor(rows).slice(0, 1);
    const save = {
      name: payees[0].name,
      counterparty: payees[0].counterparty,
      group,
      request: 1,
    };
    let state = sheetReducer(emptySheet, { type: "open", payees, remove: true });
    state = sheetReducer(state, { type: "save", save, advance: true });
    expect(state.index).toBe(0);
    expect(state.open).toBe(true);
    state = sheetReducer(state, { type: "settled", request: 1, failed: false });
    expect(state.open).toBe(false);
    expect(state.errors).toEqual([]);
  },
);

test("a single-payee failure stays on that Payee with its spelling and retry, then closes on retry success", () => {
  const payees = payeesFor(rows).slice(0, 1);
  const save = {
    name: payees[0].name,
    counterparty: payees[0].counterparty,
    group: "food" as const,
    request: 1,
  };
  let state = sheetReducer(emptySheet, { type: "open", payees, remove: true });
  state = sheetReducer(state, { type: "save", save, advance: true });
  state = sheetReducer(state, { type: "settled", request: 1, failed: true });
  expect(state.open).toBe(true);
  expect(state.index).toBe(0);
  expect(state.errors).toEqual([save]);
  state = sheetReducer(state, { type: "save", save: { ...save, request: 2 }, advance: false });
  expect(state.open).toBe(true);
  expect(state.index).toBe(0);
  expect(state.errors).toEqual([]);
  state = sheetReducer(state, { type: "settled", request: 2, failed: false });
  expect(state.open).toBe(false);
});

test.each([
  [1, 2],
  [2, 1],
])("the stepper closes only after every save succeeds (settle order %i, %i)", (first, last) => {
  const payees = payeesFor(rows).slice(0, 2);
  let state = sheetReducer(emptySheet, { type: "open", payees, remove: false });
  for (const [index, payee] of payees.entries()) {
    state = sheetReducer(state, {
      type: "save",
      save: {
        name: payee.name,
        counterparty: payee.counterparty,
        group: "food",
        request: index + 1,
      },
      advance: true,
    });
  }
  expect(state.index).toBe(2);
  expect(state.open).toBe(true);
  state = sheetReducer(state, { type: "settled", request: first, failed: false });
  expect(state.open).toBe(true);
  state = sheetReducer(state, { type: "settled", request: last, failed: false });
  expect(state.open).toBe(false);
  expect(state.pending).toEqual([]);
  expect(state.errors).toEqual([]);
});

test("a save from a closed sheet cannot close a reopened single-payee sheet", () => {
  const payees = payeesFor(rows).slice(0, 1);
  const save = {
    name: payees[0].name,
    counterparty: payees[0].counterparty,
    group: "food" as const,
    request: 1,
  };
  let state = sheetReducer(emptySheet, { type: "open", payees, remove: true });
  state = sheetReducer(state, { type: "save", save, advance: true });
  state = sheetReducer(state, { type: "close" });
  expect(state.open).toBe(false);
  state = sheetReducer(state, { type: "open", payees, remove: true });
  state = sheetReducer(state, { type: "settled", request: 1, failed: false });
  expect(state.open).toBe(true);
  expect(state.index).toBe(0);
  state = sheetReducer(state, { type: "save", save: { ...save, request: 2 }, advance: true });
  state = sheetReducer(state, { type: "settled", request: 2, failed: false });
  expect(state.open).toBe(false);
});

test("unsigned formatting reads hundredths and omits a sign for negative Spent", () => {
  expect(formatUnsignedAmount(-3300000)).toBe("Rp 33.000");
  expect(formatUnsignedAmount(1250, "USD")).toBe("US$12,50");
});

test("a one-payee stepper closes after its save succeeds", () => {
  const payees = payeesFor(rows).slice(0, 1);
  let state = sheetReducer(emptySheet, { type: "open", payees, remove: false });
  const save = {
    name: payees[0].name,
    counterparty: payees[0].counterparty,
    group: "food" as const,
    request: 1,
  };
  state = sheetReducer(state, { type: "save", save, advance: true });
  expect(state.index).toBe(1);
  expect(state.open).toBe(true);
  state = sheetReducer(state, { type: "settled", request: 1, failed: false });
  expect(state.open).toBe(false);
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

test("Grab charges keep one Payee key, first spelling, and net amount in the save queue", () => {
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
  const save = { ...payees[0], group: "food" as const, request: 1 };
  let state = sheetReducer(emptySheet, { type: "open", payees, remove: true });
  state = sheetReducer(state, { type: "save", save, advance: true });
  state = sheetReducer(state, { type: "settled", request: 1, failed: true });
  expect(state.payees).toEqual(payees);
  expect(state.errors).toEqual([save]);
});
