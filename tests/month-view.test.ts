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
import { TrendsView } from "../app/trends-view";
import { summarizeTrends } from "../convex/spendingRules";
import { PaceReadout, paceDayAt, paceDayForKey, paceScale } from "../app/pace-chart";

const rows: MonthTransaction[] = [
  {
    _id: "3",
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
    counterparty: "Fictional foreign",
    amountMinor: 1000,
    currency: "USD",
    direction: "debit",
    occurredAt: Date.parse("2026-10-01T01:30:00+07:00"),
    big: false,
    group: "food",
  },
];
const data: MonthData = {
  spentMinor: 8000,
  everydayMinor: 8000,
  bigMinor: 0,
  normalMinor: 5000,
  pace: { everydayMinor: [-2000, 8000], normalMinor: [4000, ...Array(30).fill(5000)] },
  repeating: [],
  groups: [
    { group: "own", amountMinor: 90000, count: 1 },
    { group: "food", amountMinor: 0, count: 1 },
    { group: null, amountMinor: 8000, count: 2 },
  ],
  transactions: rows,
  ungroupedPayees: 1,
  earliestMonth: "2026-09",
  suggestions: [],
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
      onEndRepeatingPayment: async () => {},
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

test("the month headline stays total Spent and the split and normal line name Everyday", () => {
  const html = render("2026-10", {
    ...data,
    spentMinor: 108000,
    everydayMinor: 8000,
    bigMinor: 100000,
  });
  expect(html).toContain(`class="spent-amount">${formatUnsignedAmount(108000)}`);
  expect(html).toContain(`<dt>Everyday</dt><dd>${formatUnsignedAmount(8000)}</dd>`);
  expect(html).toContain(`<dt>Big payments</dt><dd>${formatUnsignedAmount(100000)}</dd>`);
  expect(html).toContain(`Normal everyday by 2 Oct: ${formatUnsignedAmount(5000)}`);
  expect(html).toContain('href="/trends?month=2026-10"');
});

test.each(["2026-10", "2026-09"])(
  "Big payments lists names, dates, Groups and signed amounts in %s",
  (month) => {
    const big = [
      {
        ...rows[0],
        _id: "rent",
        counterparty: "FICTIONAL RENT",
        group: "rent" as const,
        big: true,
        amountMinor: 200_000_000,
        occurredAt: Date.parse(`${month}-01T12:00:00+07:00`),
      },
      {
        ...rows[1],
        _id: "refund",
        counterparty: "FICTIONAL FLIGHT",
        group: "travel" as const,
        big: true,
        amountMinor: 200_000_001,
        occurredAt: Date.parse(`${month}-02T12:00:00+07:00`),
      },
      {
        ...rows[0],
        _id: "grab",
        counterparty: "GRAB* FAKE",
        group: "transport" as const,
        big: true,
        trip: { kind: "ride" as const, from: "North Gate", to: "Fable House" },
      },
    ];
    const html = render(month, { ...data, transactions: [...big, ...rows] });
    const section = html.match(/<section class="big-payments".*?<\/section>/)?.[0] ?? "";
    expect(section).toContain("Big payments");
    expect(section.match(/<a class="transaction-row"/g)).toHaveLength(3);
    expect(section).toContain(`href="/payee?name=FICTIONAL%20RENT&amp;month=${month}"`);
    expect(section).toContain(`href="/payee?name=FICTIONAL%20FLIGHT&amp;month=${month}"`);
    expect(section).toContain(`href="/payee?name=GRAB&amp;month=${month}"`);
    expect(section).toContain("Fictional Rent");
    expect(section).toContain("Fictional Flight");
    expect(section).toContain("North Gate → Fable House");
    expect(section).toContain(`dateTime="${month}-01"`);
    expect(section).toContain("· Rent");
    expect(section).toContain("· Travel");
    expect(section).toContain(`−${formatUnsignedAmount(200_000_000)}`);
    expect(section).toContain(`+${formatUnsignedAmount(200_000_001)}`);
    expect(section).not.toContain("Fictional cafe");
  },
);

test("the Big payments section stays hidden with no Big Payments", () => {
  expect(render()).not.toContain('class="big-payments"');
  expect(render("2026-09")).not.toContain('class="big-payments"');
});

test("Trends renders linked bars with amount names, marks this month so far, and shows Group rows with current and usual amounts", () => {
  const transactions = ["07", "08", "09", "10"].flatMap((month, index) => [
    {
      ...rows[0],
      counterparty: "Fictional cafe",
      amountMinor: (index + 1) * 10000,
      occurredAt: Date.parse(`2026-${month}-01T00:00:00+07:00`),
    },
    {
      ...rows[0],
      counterparty: "Fictional rent",
      amountMinor: 100000,
      occurredAt: Date.parse(`2026-${month}-01T00:00:00+07:00`),
    },
    {
      ...rows[0],
      counterparty: "Fictional unknown",
      amountMinor: 2000,
      occurredAt: Date.parse(`2026-${month}-01T00:00:00+07:00`),
    },
  ]);
  const trends = summarizeTrends(
    transactions,
    new Map([
      ["FICTIONAL CAFE", "food"],
      ["FICTIONAL RENT", "rent"],
    ]),
    "2026-10-09",
    "2025-01",
  );
  const html = renderToStaticMarkup(
    createElement(TrendsView, { data: trends, returnMonth: "2026-08" }),
  );
  expect(html.match(/class="trend-month"/g)).toHaveLength(12);
  expect(html).toContain('href="/?month=2026-08"');
  expect(html).toContain(
    'aria-label="October 2026 so far: Everyday Rp 420, Big payments Rp 1.000"',
  );
  expect(html).toContain('aria-label="September 2026: Everyday Rp 320, Big payments Rp 1.000"');
  expect(html).toContain('href="/?month=2026-09"');
  expect(html).toContain('class="trend-partial">so far</span>');
  expect(html.match(/class="trend-group-row"/g)).toHaveLength(3);
  const groupRows = html.match(/<li class="trend-group-row".*?<\/li>/g) ?? [];
  for (const [index, label, amount] of [
    [0, "Food &amp; drink", "Rp 400"],
    [1, "Rent", "Rp 1.000"],
    [2, "Not grouped", "Rp 20"],
  ] as const) {
    expect(groupRows[index]).toContain(`<h3>${label}</h3>`);
    expect(groupRows[index]).toContain(
      `<p><span class="sr-only">This month so far: </span>${amount}</p>`,
    );
  }
  expect(html.match(/class="trend-spark"/g)).toHaveLength(3);
  expect(html.match(/<rect /g)).toHaveLength(60);
  expect(html).toContain('data-group="food"');
  expect(html).toContain('data-group="rent"');
  expect(html).toContain("Usual by 9 Oct Rp 200");
  expect(html).toContain(
    "Usual is the median for the same days in up to six prior months with transactions.",
  );
  expect(html).toContain("Food &amp; drink monthly Spent:");
  expect(html.indexOf("Not grouped</h3>")).toBeGreaterThan(html.indexOf("Rent</h3>"));
  expect(html).not.toContain("My accounts");
});

test("Trends hides missing usual amounts and renders loading, unavailable, and empty records", () => {
  const trends = summarizeTrends(rows, new Map(), "2026-10-02");
  const html = renderToStaticMarkup(
    createElement(TrendsView, { data: trends, returnMonth: "2026-10" }),
  );
  expect(html).not.toMatch(/Usual(?: by \d+ \w+)? Rp/);
  expect(html.match(/class="trend-month"/g)).toHaveLength(1);
  expect(
    renderToStaticMarkup(createElement(TrendsView, { data: undefined, returnMonth: "2026-10" })),
  ).toContain('role="status">Loading trends…');
  expect(
    renderToStaticMarkup(createElement(TrendsView, { data: null, returnMonth: "2026-10" })),
  ).toContain("This record is unavailable.");
  expect(
    renderToStaticMarkup(
      createElement(TrendsView, {
        data: summarizeTrends([], new Map(), "2026-10-02"),
        returnMonth: "2026-10",
      }),
    ),
  ).toContain("No transactions yet.");
});

test("Trends labels the full-month usual without a date on the last day", () => {
  const transactions = ["07", "08", "09"].map((month) => ({
    ...rows[0],
    occurredAt: Date.parse(`2026-${month}-20T00:00:00+07:00`),
    amountMinor: 20000,
  }));
  const html = renderToStaticMarkup(
    createElement(TrendsView, {
      data: summarizeTrends(transactions, new Map(), "2026-10-31"),
      returnMonth: "2026-10",
    }),
  );
  expect(html).toContain("Usual Rp 200");
  expect(html).not.toContain("Usual by");
  expect(html).toContain(
    "This month · Usual is the median of up to six prior months with transactions.",
  );
});

test("Grab ride and tip rows show trips while Payee labels and other rows keep their names", () => {
  const grabRows: MonthTransaction[] = (["ride", "tip"] as const).map((kind, index) => ({
    ...rows[0],
    _id: `grab-${kind}`,
    counterparty: `Grab* A-FICT26BOOK000${index + 1}`,
    group: "transport",
    trip: { kind, from: "North Gate Lantern Mall", to: "Fable House" },
  }));
  const html = render("2026-10", { ...data, transactions: [...grabRows, ...rows] });
  expect(html).toContain('<span class="payee-name">North Gate Lantern Mall → Fable House</span>');
  expect(html).toContain(
    '<span class="payee-name">Tip · North Gate Lantern Mall → Fable House</span>',
  );
  expect(html).toContain('<span class="payee-name">Fictional cafe</span>');
  expect(html).toContain('<span class="payee-name">Fictional foreign</span>');
  expect(html).toContain("· Transport");
  expect(payeesFor(grabRows)).toMatchObject([
    { name: "GRAB", counterparty: grabRows[0].counterparty },
  ]);
  const sheet = renderSheet(
    sheetReducer(emptySheet, { type: "open", payees: payeesFor(grabRows), remove: true }),
  );
  expect(sheet).toContain("Grab");
  expect(sheet).not.toContain("North Gate Lantern Mall");
  const fallback = render("2026-10", {
    ...data,
    transactions: [{ ...grabRows[0], trip: undefined }],
  });
  expect(fallback).toContain('<span class="payee-name">Grab</span>');
});

const repeating: MonthData["repeating"] = [
  {
    name: "FICTIONAL RENT",
    counterparty: "FICTIONAL RENT",
    group: "rent",
    currency: "IDR",
    amountMinor: 200000000,
    lastPaidAt: Date.parse("2026-09-01T12:00:00+07:00"),
    nextDate: "2026-10-01",
  },
  {
    name: "FICTIONAL STREAM",
    counterparty: "FICTIONAL STREAM",
    group: "bills",
    currency: "IDR",
    amountMinor: 6500000,
    lastPaidAt: Date.parse("2026-09-07T12:00:00+07:00"),
    nextDate: "2026-10-07",
  },
  {
    name: "FICTIONAL CLOUD",
    counterparty: "FICTIONAL CLOUD",
    group: null,
    currency: "USD",
    amountMinor: 1200,
    lastPaidAt: Date.parse("2026-09-02T12:00:00+07:00"),
    nextDate: "2026-10-02",
  },
];

test("each Repeating Payment row has an End button naming its Payee and currency", () => {
  const html = render("2026-10", { ...data, repeating });
  const buttons = html.match(
    /<button[^>]*class="text-button end-repeating-payment"[^>]*>End<\/button>/g,
  );
  expect(buttons).toHaveLength(3);
  expect(buttons?.[0]).toContain('aria-label="End repeating payment to Fictional Rent in IDR"');
  expect(buttons?.[1]).toContain('aria-label="End repeating payment to Fictional Stream in IDR"');
  expect(buttons?.[2]).toContain('aria-label="End repeating payment to Fictional Cloud in USD"');
  expect(buttons?.every((button) => button.includes('type="button"'))).toBe(true);
});

test("Repeating payments show the IDR total, display names, dates, Groups, and each row's currency", () => {
  const html = render("2026-10", { ...data, repeating });
  const section = html.match(/<section class="repeating-payments".*?<\/section>/)?.[0] ?? "";
  expect(section).toContain("Repeating payments");
  expect(section).toContain(`${formatUnsignedAmount(206500000)} a month`);
  expect(section).toContain("Fictional Rent");
  expect(section).toContain("Fictional Stream");
  expect(section).toContain("Fictional Cloud");
  expect(section).toContain(`Expected <time dateTime="2026-10-01">1 Oct</time>`);
  expect(section).toContain(`Next <time dateTime="2026-10-07">7 Oct</time>`);
  expect(section).toContain(`Next <time dateTime="2026-10-02">2 Oct</time>`);
  expect(section).toContain(formatUnsignedAmount(200000000));
  expect(section).toContain(formatUnsignedAmount(6500000));
  expect(section).toContain(formatUnsignedAmount(1200, "USD"));
  expect(section).toContain('data-group="rent"');
  expect(section).toContain('data-group="bills"');
  expect(section).toContain('data-group="ungrouped"');
  expect(section).toContain("Same payee and amount about a month apart.");
  expect(html.indexOf('class="repeating-payments"')).toBeGreaterThan(
    html.indexOf('class="group-prompt"'),
  );
  expect(html.indexOf('class="repeating-payments"')).toBeLessThan(html.indexOf('class="day-list"'));
});

test("Repeating payments appear only in the current month and only with a nonempty list", () => {
  expect(render("2026-10", { ...data, repeating })).toContain('class="repeating-payments"');
  expect(render("2026-09", { ...data, repeating })).not.toContain('class="repeating-payments"');
  expect(render()).not.toContain("Repeating payments");
  expect(render("2026-10", { ...data, repeating, ungroupedPayees: 0 })).toContain(
    'class="repeating-payments"',
  );
});

test("foreign Repeating Payments show their currency and add nothing to the IDR total", () => {
  const html = render("2026-10", { ...data, repeating: [repeating[2]] });
  expect(html).toContain(`${formatUnsignedAmount(0)} a month`);
  expect(html).toContain(formatUnsignedAmount(1200, "USD"));
});

test("Pace draws two round 2px lines, a line-key legend, a fixed-size today dot, and the full month axis", () => {
  const html = render();
  const chart = html.match(/<div class="pace">.*?<\/table><\/div>/)?.[0] ?? "";
  expect(chart.match(/<polyline /g)).toHaveLength(2);
  expect(chart).toMatch(/class="pace-line pace-spent"[^>]*stroke="var\(--accent\)"/);
  expect(chart).toMatch(/class="pace-line pace-normal"[^>]*stroke="var\(--muted\)"/);
  expect(
    chart.match(/stroke-width="2" stroke-linejoin="round" stroke-linecap="round"/g),
  ).toHaveLength(2);
  const readout = chart.match(/<div class="pace-readout"[^>]*>.*?<\/div>/)?.[0] ?? "";
  expect(readout).toContain('<span class="pace-key"></span>Everyday');
  expect(readout).toContain('<span class="pace-key pace-normal"></span>Normal everyday');
  expect(chart.indexOf(readout)).toBeLessThan(chart.indexOf("<svg"));
  expect(html.indexOf('class="normal-amount"')).toBeLessThan(html.indexOf(readout));
  expect(chart).not.toContain('class="pace-legend"');
  expect(chart.slice(chart.indexOf('<div class="pace-axis"'))).not.toContain('class="pace-key');
  expect(chart).toContain('<span class="pace-key"></span>Everyday');
  expect(chart).toContain('<span class="pace-key pace-normal"></span>Normal everyday');
  expect(chart).toContain('<circle class="pace-today" r="4" fill="var(--accent)"');
  expect(chart).toContain('<circle class="pace-today-ring" r="6" fill="var(--surface)"');
  expect(chart).toContain(
    '<div class="pace-axis" aria-hidden="true"><span>1 Oct</span><span>31 Oct</span></div>',
  );
  expect(chart).toContain(
    'aria-label="Everyday pace through 2 Oct. Everyday Rp 80. Normal everyday Rp 50."',
  );
  expect(chart).toContain('role="slider" tabindex="0"');
  expect(chart).toContain('aria-valuemin="1" aria-valuemax="31" aria-valuenow="2"');
  expect(chart).toContain('style="touch-action:pan-y"');
  expect(chart).toContain('class="sr-only"><caption>Daily Everyday pace');
  expect(chart).toContain("−Rp 20");
});

test("Pace draws one line without a legend when normal is null, and names the missing value", () => {
  const html = render("2026-10", {
    ...data,
    normalMinor: null,
    pace: { ...data.pace, normalMinor: null },
  });
  expect(html.match(/<polyline /g)).toHaveLength(1);
  expect(html).not.toContain('class="pace-legend"');
  expect(html).not.toContain('class="pace-line pace-normal"');
  const readout = '<div class="pace-readout" aria-hidden="true"></div>';
  expect(html).toContain(readout);
  expect(html.indexOf(readout)).toBeLessThan(html.indexOf("<svg"));
  expect(html).toContain(
    'aria-label="Everyday pace through 2 Oct. Everyday Rp 80. Normal everyday unavailable."',
  );
});

test("a past Pace chart names its last day's two values and has no today dot", () => {
  const html = render("2026-09", {
    ...data,
    pace: { everydayMinor: Array(30).fill(8000), normalMinor: Array(30).fill(5000) },
  });
  expect(html).toContain(
    'aria-label="Everyday pace through 30 Sept. Everyday Rp 80. Normal everyday Rp 50."',
  );
  expect(html).not.toContain('class="pace-today"');
});

test("Pace uses one y scale for both series, includes negatives, and handles an all-zero month", () => {
  const y = paceScale({ everydayMinor: [100, -100], normalMinor: [200, 400] });
  expect(y(-100)).toBeGreaterThan(y(0));
  expect(y(100)).toBeLessThan(y(0));
  expect(y(400)).toBeLessThan(y(200));
  expect(y(-100)).toBeLessThan(144);
  expect(y(400)).toBeGreaterThan(0);
  expect(Number.isFinite(paceScale({ everydayMinor: [0, 0], normalMinor: null })(0))).toBe(true);
});

test("pointer scrubbing snaps and clamps days across chart sizes, including future normal days", () => {
  expect(paceDayAt(112, 100, 360, 31)).toBe(1);
  expect(paceDayAt(280, 100, 360, 31)).toBe(16);
  expect(paceDayAt(284, 100, 360, 31)).toBe(16);
  expect(paceDayAt(287, 100, 360, 31)).toBe(17);
  expect(paceDayAt(448, 100, 360, 31)).toBe(31);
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

test("the scrub readout shows the selected date and both values with line keys", () => {
  const html = renderToStaticMarkup(
    createElement(PaceReadout, {
      date: "2026-09-09",
      everydayMinor: -2000,
      normalMinor: 4000,
    }),
  );
  expect(html).toContain('<time dateTime="2026-09-09">9 Sept</time>');
  expect(html).toContain('<span class="pace-key"></span><strong>−Rp 20</strong>');
  expect(html).toContain('<span class="pace-key pace-normal"></span><strong>Rp 40</strong>');
  expect(html).not.toContain("This month");
  expect(html).not.toContain("Normal");
});

test("the scrub readout keeps both large negative values intact", () => {
  const html = renderToStaticMarkup(
    createElement(PaceReadout, {
      date: "2026-09-09",
      everydayMinor: -9999999900,
      normalMinor: -9999999900,
    }),
  );
  expect(html).toContain('<time dateTime="2026-09-09">9 Sept</time>');
  expect(html.match(/<strong>−Rp 99\.999\.999<\/strong>/g)).toHaveLength(2);
  expect(html).toContain('<span class="pace-key"></span><strong>−Rp 99.999.999</strong>');
  expect(html).toContain(
    '<span class="pace-key pace-normal"></span><strong>−Rp 99.999.999</strong>',
  );
  expect(html).not.toContain("This month");
  expect(html).not.toContain("Normal");
});

test("future scrub days show normal without a this-month value", () => {
  const future = renderToStaticMarkup(
    createElement(PaceReadout, {
      date: "2026-10-07",
      everydayMinor: undefined,
      normalMinor: 5000,
    }),
  );
  expect(future).toContain('<time dateTime="2026-10-07">7 Oct</time>');
  expect(future).toContain("<strong>Rp 50</strong>");
  expect(future).toContain('class="pace-key pace-normal"');
  expect(future).not.toContain('class="pace-key"');
  expect(future.match(/<strong>/g)).toHaveLength(1);
});

test("the scrub readout omits missing normal and keeps a zero this-month value", () => {
  const withoutNormal = renderToStaticMarkup(
    createElement(PaceReadout, {
      date: "2026-10-01",
      everydayMinor: 0,
      normalMinor: null,
    }),
  );
  expect(withoutNormal).toContain('<time dateTime="2026-10-01">1 Oct</time>');
  expect(withoutNormal).toContain("<strong>Rp 0</strong>");
  expect(withoutNormal).toContain('class="pace-key"');
  expect(withoutNormal).not.toContain("pace-normal");
  expect(withoutNormal).not.toContain("Normal");
  expect(withoutNormal.match(/<strong>/g)).toHaveLength(1);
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
  expect(html).toContain("Normal everyday by 2 Oct:");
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
  const html = render("2026-09", {
    ...data,
    normalMinor: null,
    pace: { everydayMinor: Array(30).fill(8000), normalMinor: null },
    ungroupedPayees: 0,
  });
  expect(html).toContain("Spent in September 2026");
  expect(html).not.toContain("normal-amount");
  expect(html).not.toContain("group-prompt");
  expect(html).toMatch(/aria-label="Previous month" disabled=""/);
  expect(html).not.toMatch(/aria-label="Next month" disabled=""/);
  expect(render("2026-09")).toContain("Normal everyday in a month:");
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
