// @vitest-environment node
import { expect, test } from "vitest";
import {
  buildPeriodReport,
  formatCsvReport,
  formatSvgCard,
  formatWhatsAppReport,
  periodWindow,
  reportFilename,
  type ExportPeriod,
} from "../domain/export";
import { groups, type GroupId } from "../domain/groups";
import { groupLabels } from "../domain/reportText";
import type { Transaction } from "../domain/model";

function tx(overrides: Partial<Transaction> & { _id: string; occurredDate: string }): Transaction {
  return {
    _id: overrides._id,
    _creationTime: 0,
    emailId: overrides.emailId ?? null,
    parserId: overrides.parserId ?? "ingest:voice",
    amountMinor: overrides.amountMinor ?? 4_500_000,
    currency: overrides.currency ?? "IDR",
    direction: overrides.direction ?? "debit",
    counterparty: overrides.counterparty ?? "Kopi Kenangan",
    occurredAt: Date.parse(`${overrides.occurredDate}T12:00:00+07:00`),
    ...(overrides.incoming ? { incoming: true } : {}),
  };
}

const windowCases: [string, ExportPeriod, string, string, string, string, boolean][] = [
  // case, period, anchor, today, from, through, partial
  ["past week", "weekly", "2026-09-10", "2026-09-20", "2026-09-07", "2026-09-13", false],
  [
    "week anchored on Monday",
    "weekly",
    "2026-09-07",
    "2026-09-20",
    "2026-09-07",
    "2026-09-13",
    false,
  ],
  [
    "week anchored on Sunday",
    "weekly",
    "2026-09-13",
    "2026-09-20",
    "2026-09-07",
    "2026-09-13",
    false,
  ],
  ["week that holds today", "weekly", "2026-09-14", "2026-09-14", "2026-09-14", "2026-09-14", true],
  ["today midweek", "weekly", "2026-09-10", "2026-09-10", "2026-09-07", "2026-09-10", true],
  [
    "today on Sunday closes the week",
    "weekly",
    "2026-09-13",
    "2026-09-13",
    "2026-09-07",
    "2026-09-13",
    false,
  ],
  ["past two weeks", "biweekly", "2026-09-10", "2026-09-20", "2026-08-31", "2026-09-13", false],
  [
    "two weeks that hold today",
    "biweekly",
    "2026-09-14",
    "2026-09-14",
    "2026-09-07",
    "2026-09-14",
    true,
  ],
  [
    "week across a month end",
    "weekly",
    "2028-02-29",
    "2028-03-10",
    "2028-02-28",
    "2028-03-05",
    false,
  ],
  [
    "week across a year end",
    "weekly",
    "2026-12-31",
    "2027-01-10",
    "2026-12-28",
    "2027-01-03",
    false,
  ],
  [
    "two weeks across a year end",
    "biweekly",
    "2026-12-31",
    "2027-01-10",
    "2026-12-21",
    "2027-01-03",
    false,
  ],
  ["past month", "monthly", "2026-08-15", "2026-09-14", "2026-08-01", "2026-08-31", false],
  [
    "month anchored on its last day",
    "monthly",
    "2026-02-28",
    "2026-03-15",
    "2026-02-01",
    "2026-02-28",
    false,
  ],
  ["leap February", "monthly", "2028-02-10", "2028-03-10", "2028-02-01", "2028-02-29", false],
  [
    "month that holds today",
    "monthly",
    "2026-09-14",
    "2026-09-14",
    "2026-09-01",
    "2026-09-14",
    true,
  ],
  [
    "today on a month end closes the month",
    "monthly",
    "2026-09-30",
    "2026-09-30",
    "2026-09-01",
    "2026-09-30",
    false,
  ],
];

test.each(windowCases)(
  "periodWindow: %s",
  (_case, period, anchor, today, from, through, partial) => {
    const window = periodWindow(period, anchor, today);
    expect(window).toMatchObject({ from, through, partial });
    expect(window.fromMs).toBe(Date.parse(`${from}T00:00:00+07:00`));
    expect(window.beforeMs - window.fromMs).toBe(
      Date.parse(`${through}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`) + 86_400_000,
    );
  },
);

test("periodWindow labels name the period in Indonesian and mark a partial one", () => {
  const label = (period: ExportPeriod, anchor: string, today: string) =>
    periodWindow(period, anchor, today).label;
  expect(label("weekly", "2026-09-10", "2026-09-20")).toBe("Mingguan, 7–13 September 2026");
  expect(label("weekly", "2026-09-14", "2026-09-14")).toBe(
    "Minggu ini (sampai hari ini), 14 September 2026",
  );
  expect(label("biweekly", "2026-09-10", "2026-09-20")).toBe(
    "Dua mingguan, 31 Agustus – 13 September 2026",
  );
  expect(label("biweekly", "2026-09-14", "2026-09-14")).toBe(
    "Dua minggu terakhir (sampai hari ini), 7–14 September 2026",
  );
  expect(label("monthly", "2026-08-15", "2026-09-14")).toBe("Bulanan, 1–31 Agustus 2026");
  expect(label("monthly", "2026-09-14", "2026-09-14")).toBe(
    "Bulan ini (sampai hari ini), 1–14 September 2026",
  );
  expect(label("weekly", "2026-12-31", "2027-01-10")).toBe(
    "Mingguan, 28 Desember 2026 – 3 Januari 2027",
  );
});

test("periodWindow rejects a future or invalid date", () => {
  expect(() => periodWindow("weekly", "2026-09-15", "2026-09-14")).toThrow(RangeError);
  expect(() => periodWindow("weekly", "2026-02-30", "2026-09-14")).toThrow();
  expect(() => periodWindow("weekly", "2026-09-10", "yesterday")).toThrow();
});

test("reportFilename carries the period and, for a partial one, the last day", () => {
  const window = (anchor: string, today: string) => periodWindow("weekly", anchor, today);
  expect(reportFilename(window("2026-12-08", "2026-12-10"), "pdf")).toBe(
    "fud-laporan-mingguan-2026-12-07-sampai-2026-12-10.pdf",
  );
  expect(reportFilename(window("2026-12-01", "2026-12-10"), "pdf")).toBe(
    "fud-laporan-mingguan-2026-11-30.pdf",
  );
  expect(reportFilename(periodWindow("biweekly", "2026-12-01", "2026-12-10"), "xlsx")).toBe(
    "fud-laporan-dua-mingguan-2026-11-23.xlsx",
  );
});

test("every Group has an Indonesian report label", () => {
  for (const { id } of groups) expect(groupLabels[id].trim()).not.toBe("");
});

test("buildPeriodReport computes net IDR Spent, refunds, incoming exclusions, My accounts, and foreign currencies across all formats", () => {
  const payees = new Map<string, GroupId>([
    ["KOPI KENANGAN", "food"],
    ["=EVIL SHOP", "shopping"],
    ["TRANSFER OWN", "own"],
  ]);
  const transactions: Transaction[] = [
    tx({
      _id: "1",
      occurredDate: "2026-09-10",
      counterparty: "Kopi Kenangan",
      amountMinor: 4_500_000,
    }),
    tx({
      _id: "2",
      occurredDate: "2026-09-11",
      counterparty: "=EVIL SHOP",
      amountMinor: 90_000_000,
    }),
    tx({
      _id: "2b",
      occurredDate: "2026-09-11",
      counterparty: "=EVIL SHOP",
      amountMinor: 10_000_000,
      direction: "credit",
    }),
    tx({
      _id: "3",
      occurredDate: "2026-09-12",
      counterparty: "Transfer Own",
      amountMinor: 500_000_000,
    }),
    tx({
      _id: "3b",
      occurredDate: "2026-09-12",
      counterparty: "Payroll",
      amountMinor: 900_000_000,
      direction: "credit",
      incoming: true,
    }),
    tx({
      _id: "4",
      occurredDate: "2026-09-13",
      counterparty: "Apple Cloud",
      amountMinor: 999,
      currency: "USD",
    }),
    tx({ _id: "5", occurredDate: "2026-09-01", counterparty: "Old Lunch", amountMinor: 3_000_000 }),
  ];

  const report = buildPeriodReport(transactions, payees, {
    period: "weekly",
    anchorDate: "2026-09-10",
    today: "2026-09-20",
  });

  expect(report.idr.spentMinor).toBe(84_500_000);
  expect(report.idr.paymentsMinor).toBe(94_500_000);
  expect(report.idr.refundsMinor).toBe(10_000_000);
  expect(report.idr.count).toBe(3);
  expect(report.otherCurrencies).toEqual([{ currency: "USD", netMinor: 999, count: 1 }]);
  expect(report.transactions.map((row) => row.id)).toEqual(["4", "3b", "3", "2b", "2", "1"]);

  const whatsapp = formatWhatsAppReport(report);
  expect(whatsapp).toContain("*Fud · Mingguan, 7–13 September 2026*");
  expect(whatsapp).toContain("Pengeluaran: *Rp 845.000*");
  expect(whatsapp).toContain("Pembayaran: Rp 945.000 · Refund: Rp 100.000");
  expect(whatsapp).toContain("*Grup teratas*");
  expect(whatsapp).toContain("Belanja: Rp 800.000");
  expect(whatsapp).toContain("*Mata uang lain (tidak termasuk total Rupiah)*");
  expect(whatsapp).toContain("USD 9,99");
  expect(whatsapp).not.toContain("Big Payment");

  const csv = formatCsvReport(report);
  expect(csv.startsWith("\uFEFF")).toBe(true);
  expect(csv).toContain("'=EVIL SHOP");
  expect(csv.split("\r\n")[0]).toBe(
    "\uFEFFTanggal (WIB),Penerima,Grup,Arah,Jumlah,Mata uang,Status,Sumber",
  );
  expect(csv).toContain("Uang masuk");
  expect(csv).toContain("Rekening sendiri");
  expect(csv).not.toContain("Big Payment");

  const svg = formatSvgCard(report);
  expect(svg).toContain("<svg");
  expect(svg).toContain("Mingguan, 7–13 September 2026");
  expect(svg).toContain("Payments");
  expect(svg).not.toContain("Big Payments");
});
