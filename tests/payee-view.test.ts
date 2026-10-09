// @vitest-environment happy-dom

import { act, createElement } from "react";
import { createRoot, type Root } from "react-dom/client";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { PayeeView, type PayeeData } from "../app/payee-view";
import { MonthView, PayeeGroupSheet } from "../app/month-view";
import { emptySheet, payeesFor, sheetReducer, type MonthData } from "../app/month";
import { formatUnsignedAmount, netAmount } from "../app/money";
import { groups } from "../convex/groups";
import { payeeData } from "./fixtures/payee";

let root: Root;
let container: HTMLDivElement;
beforeEach(() => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  container = document.createElement("div");
  document.body.append(container);
  root = createRoot(container);
});
afterEach(async () => {
  await act(async () => root.unmount());
  container.remove();
  vi.unstubAllGlobals();
});

const props = (data: PayeeData | null | undefined = payeeData()) => ({
  data,
  returnMonth: "2026-08",
  onSetPayeeGroup: vi.fn(async () => {}),
});
const render = (data: PayeeData | null | undefined = payeeData()) =>
  renderToStaticMarkup(createElement(PayeeView, props(data)));
const button = (text: string) =>
  [...container.querySelectorAll("button")].find((button) => button.textContent?.trim() === text)!;

test("Payee renders display name, Group, all-time stats and Jakarta first/latest dates", () => {
  const html = render();
  expect(html).toContain("<h1>Grab</h1>");
  expect(html).toContain("Not grouped");
  expect(html).toContain('href="/?month=2026-08"');
  expect(html).toContain(`<h2 id=`);
  expect(html).toContain(`>Spent</h2><p class="spent-amount">${netAmount(29300)}`);
  expect(html).toContain("<dt>Payments</dt><dd>4</dd>");
  expect(html).toContain(`<dt>Average IDR debit</dt><dd>${netAmount(15150)}</dd>`);
  expect(html).toContain('<time dateTime="2024-01-01">1 Jan 2024</time>');
  expect(html).toContain('<time dateTime="2026-10-02">2 Oct 2026</time>');
});

test("Payee bars name months and net IDR amounts, and month headings link to their screens", () => {
  const html = render();
  expect(html.match(/class="trend-month"/g)).toHaveLength(12);
  expect(html).toContain(`aria-label="October 2026: ${netAmount(9100)}"`);
  expect(html).toContain(`aria-label="September 2026: ${netAmount(0)}"`);
  const records = html.slice(html.indexOf('class="payee-transactions'));
  for (const month of ["2026-10", "2026-09", "2024-01"])
    expect(records).toContain(`href="/?month=${month}"`);
  expect(records.indexOf("October 2026")).toBeLessThan(records.indexOf("September 2026"));
  expect(records.indexOf("September 2026")).toBeLessThan(records.indexOf("January 2024"));
  expect(records).toContain("Lantern Gate → Maple Court");
  expect(records).toContain(`+${formatUnsignedAmount(1000)}`);
  expect(records).toContain(`−${formatUnsignedAmount(500, "USD")}`);
  expect(records).toContain("2 Oct · 00:00");
});

test("My accounts shows IDR net as not counted; a negative bar has its signed name", () => {
  expect(render(payeeData("own"))).toContain("IDR net · not counted");
  expect(render(payeeData("own"))).toContain(netAmount(29300));
  const data = payeeData();
  data.months[11].amountMinor = -100;
  expect(render(data)).toContain(`aria-label="October 2026: ${netAmount(-100)}"`);
});

test("Payee loading, unavailable, empty, and missing average states render without a sheet", () => {
  expect(renderToStaticMarkup(createElement(PayeeView, { ...props(), data: undefined }))).toContain(
    "Loading this payee…",
  );
  expect(render(null)).toContain("This record is unavailable.");
  const html = render({
    ...payeeData(),
    transactions: [],
    months: [],
    count: 0,
    spentMinor: 0,
    averageDebitMinor: null,
    firstDate: null,
    latestDate: null,
  });
  expect(html).toContain("No transactions for this payee.");
  expect(html).toContain("<dt>Average IDR debit</dt><dd>—</dd>");
  expect(html).not.toContain("<dialog");
});

test("Change opens the reused sheet; Suggested saves its Group and closes on success", async () => {
  const viewProps = props();
  await act(async () => root.render(createElement(PayeeView, viewProps)));
  await act(async () => button("Change").click());
  const dialog = container.querySelector("dialog")!;
  expect(dialog.open).toBe(true);
  expect(dialog.textContent).toContain("all time");
  expect(button("Transport · Suggested")).toBeDefined();
  expect(
    [...container.querySelectorAll(".group-choices button")].map((button) =>
      button.textContent?.trim(),
    ),
  ).toEqual(groups.map(({ label }) => label));
  await act(async () => button("Transport · Suggested").click());
  expect(viewProps.onSetPayeeGroup).toHaveBeenCalledExactlyOnceWith("GRAB", "transport");
  expect(container.querySelector("dialog")).toBeNull();
});

test("the sheet offers Suggested only for the current Not grouped Payee with a suggestion", () => {
  for (const [data, suggestions, visible] of [
    [payeeData(), [{ name: "GRAB", group: "food" as const }], true],
    [payeeData(), [], false],
    [payeeData(), [{ name: "LANTERN", group: "food" as const }], false],
    [payeeData("transport"), [{ name: "GRAB", group: "food" as const }], false],
  ] as const) {
    const html = renderToStaticMarkup(
      createElement(PayeeGroupSheet, {
        sheet: sheetReducer(emptySheet, {
          type: "open",
          payees: payeesFor(data.transactions),
          remove: true,
        }),
        groupChoices: groups,
        suggestions,
        onClose: () => {},
        onSave: () => {},
      }),
    );
    expect(html.includes("Food &amp; drink · Suggested")).toBe(visible);
  }
});

function monthData(): MonthData {
  const data = payeeData();
  return {
    spentMinor: 9100,
    everydayMinor: 9100,
    bigMinor: 0,
    normalMinor: null,
    pace: { everydayMinor: Array(9).fill(9100), normalMinor: null },
    groups: [{ group: null, amountMinor: 9100, count: 2 }],
    repeating: [],
    suggestions: [{ name: "GRAB", group: "transport" }],
    earliestMonth: "2024-01",
    ungroupedPayees: 1,
    transactions: data.transactions.filter(({ currency }) => currency === "IDR").slice(0, 2),
  };
}

test("month day rows and Big rows link with encoded Payee keys; Repeating names retain End", () => {
  const name = "LANTERN & MAPLE / KOPI";
  const data = monthData();
  data.transactions = [{ ...data.transactions[0], counterparty: ` \t${name}\n `, big: true }];
  data.repeating = [
    {
      name,
      counterparty: name,
      currency: "IDR",
      amountMinor: 1000,
      lastPaidAt: 1,
      nextDate: "2026-10-10",
      group: null,
    },
  ];
  const html = renderToStaticMarkup(
    createElement(MonthView, {
      data,
      month: "2026-10",
      today: "2026-10-09",
      groupChoices: groups,
      onChangeMonth: () => {},
      onSetPayeeGroup: async () => {},
      onEndRepeatingPayment: async () => {},
    }),
  );
  const url = "/payee?name=LANTERN%20%26%20MAPLE%20%2F%20KOPI&amp;month=2026-10";
  expect(
    html.match(new RegExp(`href="${url.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}"`, "g")),
  ).toHaveLength(3);
  expect(html).toContain('class="text-button end-repeating-payment"');
});

test("the month prompt still opens the stepper; Suggested saves and advances to the next Payee", async () => {
  const data = monthData();
  data.transactions.push({
    ...data.transactions[0],
    _id: "maple",
    counterparty: "MAPLE APOTEK",
    amountMinor: 1,
  });
  data.ungroupedPayees = 2;
  const save = vi.fn(async () => {});
  await act(async () =>
    root.render(
      createElement(MonthView, {
        data,
        month: "2026-10",
        today: "2026-10-09",
        groupChoices: groups,
        onChangeMonth: () => {},
        onSetPayeeGroup: save,
        onEndRepeatingPayment: async () => {},
      }),
    ),
  );
  await act(async () => container.querySelector<HTMLButtonElement>(".group-prompt")!.click());
  expect(container.querySelector("dialog")!.open).toBe(true);
  await act(async () => button("Transport · Suggested").click());
  expect(save).toHaveBeenCalledExactlyOnceWith("GRAB", "transport");
  expect(container.querySelector("dialog h2")!.textContent).toBe("Maple Apotek");
  expect(container.querySelector(".suggested-group")).toBeNull();
  expect(container.querySelector(".sheet-step")!.textContent).toBe("2 of 2");
});
