// @vitest-environment node
import { expect, test } from "vitest";
import {
  buildPeriodReport,
  formatCsvReport,
  formatSvgCard,
  formatWhatsAppReport,
  periodWindow,
} from "../domain/export";
import type { GroupId } from "../domain/groups";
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

test("periodWindow computes weekly, biweekly, and monthly Jakarta bounds accurately", () => {
  expect(periodWindow("weekly", "2026-09-14")).toMatchObject({
    from: "2026-09-08",
    through: "2026-09-14",
  });
  expect(periodWindow("biweekly", "2026-09-14")).toMatchObject({
    from: "2026-09-01",
    through: "2026-09-14",
  });
  expect(periodWindow("monthly", "2026-09-14")).toMatchObject({
    from: "2026-09-01",
    through: "2026-09-14",
  });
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
    anchorDate: "2026-09-14",
  });

  expect(report.idr.spentMinor).toBe(84_500_000);
  expect(report.idr.paymentsMinor).toBe(94_500_000);
  expect(report.idr.refundsMinor).toBe(10_000_000);
  expect(report.idr.count).toBe(3);
  expect(report.otherCurrencies).toEqual([{ currency: "USD", netMinor: 999, count: 1 }]);
  expect(report.transactions.map((row) => row.id)).toEqual(["4", "3b", "3", "2b", "2", "1"]);

  const whatsapp = formatWhatsAppReport(report);
  expect(whatsapp).toContain("*Fud · Weekly (2026-09-08 to 2026-09-14)*");
  expect(whatsapp).toContain("Shopping");
  expect(whatsapp).toContain("USD 9.99");
  expect(whatsapp).not.toContain("Big Payment");

  const csv = formatCsvReport(report);
  expect(csv.startsWith("\uFEFF")).toBe(true);
  expect(csv).toContain("'=EVIL SHOP");
  expect(csv).toContain("Incoming");
  expect(csv).toContain("My accounts");
  expect(csv).not.toContain("Big Payment");

  const svg = formatSvgCard(report);
  expect(svg).toContain("<svg");
  expect(svg).toContain("Weekly (2026-09-08 to 2026-09-14)");
  expect(svg).toContain("Payments");
  expect(svg).not.toContain("Big Payments");
});
