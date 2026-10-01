import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { expect, test } from "vitest";
import { groups } from "../convex/groups";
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
  type MonthData,
  type MonthTransaction,
  type SheetState,
} from "../app/month";
import { MonthView, PayeeGroupSheet } from "../app/month-view";

const rows: MonthTransaction[] = [
  {
    _id: "3",
    counterparty: " Fictional   cafe ",
    amountMinor: 10000,
    currency: "IDR",
    direction: "debit",
    occurredAt: Date.parse("2026-10-02T00:30:00+07:00"),
    group: null,
  },
  {
    _id: "2",
    counterparty: "Fictional cafe",
    amountMinor: 2000,
    currency: "IDR",
    direction: "credit",
    occurredAt: Date.parse("2026-10-01T23:30:00+07:00"),
    group: null,
  },
  {
    _id: "1",
    counterparty: "Fictional account",
    amountMinor: 90000,
    currency: "IDR",
    direction: "debit",
    occurredAt: Date.parse("2026-10-01T12:30:00+07:00"),
    group: "own",
  },
  {
    _id: "0",
    counterparty: "Fictional foreign",
    amountMinor: 1000,
    currency: "USD",
    direction: "debit",
    occurredAt: Date.parse("2026-10-01T01:30:00+07:00"),
    group: "food",
  },
];
const data: MonthData = {
  spentMinor: 8000,
  normalMinor: 5000,
  groups: [
    { group: "own", amountMinor: 90000, count: 1 },
    { group: "food", amountMinor: 0, count: 1 },
    { group: null, amountMinor: 8000, count: 2 },
  ],
  transactions: rows,
  ungroupedPayees: 1,
  earliestMonth: "2026-09",
};
const render = (month = "2026-10", value: MonthData | null | undefined = data) =>
  renderToStaticMarkup(
    createElement(MonthView, {
      data: value,
      month,
      today: "2026-10-02",
      groupChoices: groups,
      onChangeMonth: () => {},
      onSetPayeeGroup: async () => {},
    }),
  );
const renderSheet = (sheet: SheetState) =>
  renderToStaticMarkup(
    createElement(PayeeGroupSheet, {
      sheet,
      groupChoices: groups,
      onClose: () => {},
      onSave: () => {},
    }),
  );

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

test("a transaction row shows a bank Payee name in normal case", () => {
  const html = render("2026-10", {
    ...data,
    transactions: [{ ...rows[0], counterparty: "PT WARUNG KHAYAL / WARUNG KHAYAL" }],
  });
  expect(html).toContain('<span class="payee-name">PT Warung Khayal / Warung Khayal</span>');
});

test.each(["Grab* A-FAKE1234CODE", "GRAB* FAKE5678"])(
  "a transaction row renders %s as Grab",
  (counterparty) => {
    const html = render("2026-10", {
      ...data,
      transactions: [{ ...rows[0], counterparty }],
    });
    expect(html).toContain('<span class="payee-name">Grab</span>');
    expect(html).not.toContain(counterparty);
  },
);

test.each([true, false])(
  "Grab charges share one Payee in the sheet and stepper, including save failures (remove: %s)",
  (remove) => {
    const payees = payeesFor([
      { ...rows[0], counterparty: "Grab* A-FAKE1234CODE" },
      { ...rows[1], counterparty: "GRAB* FAKE5678" },
    ]);
    expect(payees).toEqual([
      {
        name: "GRAB",
        counterparty: "Grab* A-FAKE1234CODE",
        amountMinor: 8000,
        otherAmounts: [],
        group: null,
      },
    ]);
    let state = sheetReducer(emptySheet, { type: "open", payees, remove });
    expect(renderSheet(state)).toMatch(/<h2[^>]*>Grab<\/h2>/);
    const save = { ...payees[0], group: "food" as const, request: 1 };
    state = sheetReducer(state, { type: "save", save, advance: true });
    state = sheetReducer(state, { type: "settled", request: 1, failed: true });
    expect(renderSheet(state)).toContain("save Grab.");
    expect(renderSheet(state)).not.toContain("FAKE");
  },
);

test.each([true, false])(
  "the sheet and stepper show normal-case titles and save failures (remove: %s)",
  (remove) => {
    const payees = payeesFor(
      rows.map((row) => ({ ...row, counterparty: row.counterparty.toUpperCase() })),
    );
    let state = sheetReducer(emptySheet, { type: "open", payees, remove });
    expect(renderSheet(state)).toMatch(/<h2[^>]*>Fictional Account<\/h2>/);
    const save = {
      name: payees[0].name,
      counterparty: payees[0].counterparty,
      group: "food" as const,
      request: 1,
    };
    state = sheetReducer(state, { type: "save", save, advance: true });
    state = sheetReducer(state, { type: "settled", request: 1, failed: true });
    expect(renderSheet(state)).toContain("save Fictional Account.");
    expect(state.errors[0]).toEqual(save);
    expect(payees[0].name).toBe("FICTIONAL ACCOUNT");
    expect(payees[0].counterparty).toBe("FICTIONAL ACCOUNT");
  },
);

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
  const state = sheetReducer(emptySheet, { type: "open", payees, remove: false });
  const html = renderSheet(state);
  expect(html).toMatch(/<h2[^>]*>Fictional cafe<\/h2>/);
  expect(html).not.toContain("FICTIONAL CAFE");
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
  const html = renderSheet(state);
  expect(html).toContain("Payees reviewed");
  expect(html).toContain("Some groups could not be saved.");
  expect(html).toContain("save Fictional account.");
  expect(html).toContain("Try again");
  expect(html).not.toContain("FICTIONAL ACCOUNT");
  expect(html).not.toContain("The choice applies to every payment to this payee.");
  expect(html).not.toContain("aria-describedby");
  const retry = { ...save, request: 3 };
  state = sheetReducer(state, { type: "save", save: retry, advance: false });
  expect(state.index).toBe(2);
  expect(state.errors).toEqual([]);
  expect(state.open).toBe(true);
  expect(renderSheet(state)).toContain("Payees reviewed");
  expect(renderSheet(state)).toContain("Saving groups…");
  expect(renderSheet(state)).not.toContain("The choice applies to every payment to this payee.");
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
    const html = renderSheet(state);
    expect(html).toMatch(/<h2[^>]*>Fictional account<\/h2>/);
    expect(html).toContain("Saving groups…");
    expect(html).not.toContain("Payees reviewed");
    state = sheetReducer(state, { type: "settled", request: 1, failed: false });
    expect(state.open).toBe(false);
    expect(state.errors).toEqual([]);
    expect(renderSheet(state)).toBe("");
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
  const html = renderSheet(state);
  expect(html).toMatch(/<h2[^>]*>Fictional account<\/h2>/);
  expect(html).toContain("save Fictional account.");
  expect(html).toContain("Try again");
  expect(html).not.toContain("FICTIONAL ACCOUNT");
  expect(html).not.toContain("Payees reviewed");
  expect(html).toContain("The choice applies to every payment to this payee.");
  state = sheetReducer(state, { type: "save", save: { ...save, request: 2 }, advance: false });
  expect(state.open).toBe(true);
  expect(state.index).toBe(0);
  expect(state.errors).toEqual([]);
  state = sheetReducer(state, { type: "settled", request: 2, failed: false });
  expect(state.open).toBe(false);
  expect(renderSheet(state)).toBe("");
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
  expect(renderSheet(state)).toContain("Saving groups…");
  expect(renderSheet(state)).not.toContain("Payees reviewed");
  state = sheetReducer(state, { type: "settled", request: first, failed: false });
  expect(state.open).toBe(true);
  expect(renderSheet(state)).not.toContain("Payees reviewed");
  state = sheetReducer(state, { type: "settled", request: last, failed: false });
  expect(state.open).toBe(false);
  expect(state.pending).toEqual([]);
  expect(state.errors).toEqual([]);
  expect(renderSheet(state)).toBe("");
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

test("the screen shows the full unsigned summary, Group counts, day labels, times and signed foreign rows", () => {
  const html = render();
  expect(html).toContain("October 2026");
  expect(html).toContain("Spent so far in October");
  expect(html).toContain(`class="spent-amount">${formatUnsignedAmount(8000)}`);
  expect(html).toContain("Normal by 2 Oct:");
  expect(html).toContain("Not counted · My accounts");
  expect(html).toContain("2 payments");
  expect(html).toContain("1 payee this month has no group");
  expect(html).toContain("Thu, 1 Oct");
  expect(html).toContain("00:30");
  expect(html).toContain("−US$10,00");
  expect(html).toContain("+Rp");
  expect(html).toMatch(/aria-label="Next month" disabled=""/);
  expect(html).not.toMatch(/aria-label="Previous month" disabled=""/);
  expect(html.indexOf("Not grouped")).toBeLessThan(html.indexOf("Not counted · My accounts"));
});

test("a past month has its own label and stops at the oldest month; a null normal line and zero prompt stay hidden", () => {
  const html = render("2026-09", { ...data, normalMinor: null, ungroupedPayees: 0 });
  expect(html).toContain("Spent in September 2026");
  expect(html).not.toContain("normal-amount");
  expect(html).not.toContain("group-prompt");
  expect(html).toMatch(/aria-label="Previous month" disabled=""/);
  expect(html).not.toMatch(/aria-label="Next month" disabled=""/);
  expect(render("2026-09")).toContain("A normal month:");
});

test("unsigned formatting reads hundredths and omits a sign for negative Spent", () => {
  expect(formatUnsignedAmount(-3300000)).toBe("Rp 33.000");
  expect(formatUnsignedAmount(1250, "USD")).toBe("US$12,50");
});

test("the single-payee sheet names its dialog, shows every Group and offers removal", () => {
  const payees = payeesFor(rows);
  const html = renderToStaticMarkup(
    createElement(PayeeGroupSheet, {
      sheet: sheetReducer(emptySheet, { type: "open", payees: [payees[2]], remove: true }),
      groupChoices: groups,
      onClose: () => {},
      onSave: () => {},
    }),
  );
  expect(html).toMatch(
    /<dialog[^>]*aria-labelledby="[^"]+-sheet-title"[^>]*aria-describedby="[^"]+-sheet-description"/,
  );
  expect(html).toContain("Fictional foreign");
  expect(html).not.toContain("FICTIONAL FOREIGN");
  expect(html).not.toContain("1 of 1");
  expect(html).toContain("The choice applies to every payment to this payee.");
  expect(html).toContain("US$10,00 · not counted");
  expect(html).toContain("Remove group");
  expect(html).toContain('aria-label="Close group choices"');
  expect(html.match(/aria-pressed=/g)).toHaveLength(groups.length);
  expect(html.match(/aria-pressed="true"/g)).toHaveLength(1);
  for (const { id } of groups) expect(html).toContain(`data-group="${id}"`);
});

test("a one-payee stepper hides removal and closes after its save succeeds", () => {
  const payees = payeesFor(rows).slice(0, 1);
  let state = sheetReducer(emptySheet, { type: "open", payees, remove: false });
  expect(renderSheet(state)).not.toContain("Remove group");
  const save = {
    name: payees[0].name,
    counterparty: payees[0].counterparty,
    group: "food" as const,
    request: 1,
  };
  state = sheetReducer(state, { type: "save", save, advance: true });
  expect(state.index).toBe(1);
  expect(state.open).toBe(true);
  expect(renderSheet(state)).toContain("Saving groups…");
  expect(renderSheet(state)).not.toContain("Payees reviewed");
  state = sheetReducer(state, { type: "settled", request: 1, failed: false });
  expect(state.open).toBe(false);
  expect(renderSheet(state)).toBe("");
});

test("an empty month renders a message and disables previous when there is no history", () => {
  const html = render("2026-10", {
    ...data,
    transactions: [],
    groups: [],
    earliestMonth: null,
    ungroupedPayees: 0,
  });
  expect(html).toContain("No transactions this month.");
  expect(html).toMatch(/aria-label="Previous month" disabled=""/);
  expect(render("2026-10", null)).toContain("This record is unavailable.");
});

test("every Group has a color in light and dark", () => {
  const css = readFileSync(new URL("../app/globals.css", import.meta.url), "utf8");
  for (const { id } of groups) {
    expect(css.match(new RegExp(`--group-${id}:`, "g")), id).toHaveLength(2);
  }
});
