import { z } from "zod";
import type { GroupId } from "./groups";
import type { Transaction } from "./model";
import { payeeKey } from "./payee";
import {
  formatCurrency,
  formatDateRange,
  formatDay,
  formatRupiah,
  groupLabels,
  ungroupedLabel,
} from "./reportText";
import { defaultPolicy, type SpendingPolicy } from "./spendingPolicy";
import {
  countsInSpent,
  jakartaDate,
  signGap,
  signLevel,
  summarizeMonth,
  validateToday,
} from "./spendingRules";

const DAY_MS = 24 * 60 * 60 * 1000;
const MAX_RANGE_DAYS = 366;

const exportPeriods = ["weekly", "biweekly", "monthly"] as const;
export const exportPeriod = z.enum(exportPeriods);
export type ExportPeriod = z.infer<typeof exportPeriod>;

/** Every period a stored report can carry: the three presets and a custom date range. */
export const reportPeriods = [...exportPeriods, "custom"] as const;
type ReportPeriod = (typeof reportPeriods)[number];

export const reportFormat = z.enum(["pdf", "xlsx", "csv", "json"]);
export type ReportFormat = z.infer<typeof reportFormat>;

export type PeriodWindow = {
  period: ReportPeriod;
  from: string;
  through: string;
  fromMs: number;
  beforeMs: number;
  label: string;
  partial: boolean;
};

type ExportTransactionRow = {
  id: string;
  localDate: string;
  counterparty: string;
  payeeKey: string;
  groupId: GroupId | null;
  groupLabel: string;
  direction: "debit" | "credit";
  amountMinor: number;
  currency: string;
  incoming: boolean;
  countsInSpent: boolean;
  source: string;
};

export type PeriodReport = {
  period: ReportPeriod;
  from: string;
  through: string;
  label: string;
  partial: boolean;
  timeZone: "Asia/Jakarta";
  amountUnit: "hundredths";
  idr: {
    spentMinor: number;
    paymentsMinor: number;
    refundsMinor: number;
    usualSpentMinor: number | null;
    sign: "above" | "far" | null;
    count: number;
  };
  otherCurrencies: { currency: string; netMinor: number; count: number }[];
  groups: { groupId: GroupId | null; label: string; amountMinor: number; count: number }[];
  transactions: ExportTransactionRow[];
};

function shiftDays(isoDate: string, days: number): string {
  validateToday(isoDate);
  const ms = Date.parse(`${isoDate}T00:00:00Z`) + days * DAY_MS;
  return new Date(ms).toISOString().slice(0, 10);
}

const presetNames: Record<ExportPeriod, string> = {
  weekly: "Mingguan",
  biweekly: "Dua mingguan",
  monthly: "Bulanan",
};

function dayCount(from: string, through: string): number {
  return (Date.parse(`${through}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / DAY_MS + 1;
}

export function periodName({
  period,
  from,
  through,
}: Pick<PeriodReport, "period" | "from" | "through">): string {
  return period === "custom" ? `${dayCount(from, through)} hari` : presetNames[period];
}

export function reportFilename(
  report: Pick<PeriodReport, "period" | "from" | "through" | "partial">,
  extension: string,
): string {
  const slug = periodName(report).toLowerCase().replaceAll(" ", "-");
  const until = report.partial || report.period === "custom" ? `-sampai-${report.through}` : "";
  return `fud-laporan-${slug}-${report.from}${until}.${extension}`;
}

function weekStart(isoDate: string): string {
  const weekday = new Date(`${isoDate}T00:00:00Z`).getUTCDay();
  return shiftDays(isoDate, -((weekday + 6) % 7));
}

function monthLastDay(month: string): string {
  const next = new Date(`${month}-01T00:00:00Z`);
  next.setUTCMonth(next.getUTCMonth() + 1);
  return new Date(next.getTime() - DAY_MS).toISOString().slice(0, 10);
}

/**
 * Calendar-aligned Jakarta periods. `anchorDate` is any date inside the period.
 * Weeks run Monday to Sunday. A period that contains `today` stops at `today`.
 */
export function periodWindow(
  period: ExportPeriod,
  anchorDate: string,
  today: string,
): PeriodWindow {
  validateToday(anchorDate);
  validateToday(today);
  if (anchorDate > today) throw new RangeError("Choose a date that is not in the future.");

  let from: string;
  let end: string;
  if (period === "monthly") {
    from = `${anchorDate.slice(0, 7)}-01`;
    end = monthLastDay(anchorDate.slice(0, 7));
  } else {
    const monday = weekStart(anchorDate);
    from = period === "weekly" ? monday : shiftDays(monday, -7);
    end = shiftDays(monday, 6);
  }
  const partial = end > today;
  const through = partial ? today : end;

  const range = formatDateRange(from, through);
  const partialNames: Record<ExportPeriod, string> = {
    weekly: "Minggu ini",
    biweekly: "Dua minggu terakhir",
    monthly: "Bulan ini",
  };
  const label = partial
    ? `${partialNames[period]} (sampai hari ini), ${range}`
    : `${periodName({ period, from, through })}, ${range}`;

  return { period, from, through, ...jakartaBounds(from, through), label, partial };
}

/** An inclusive range of Jakarta dates. It is never partial, even when it ends today. */
export function rangeWindow(from: string, through: string, today: string): PeriodWindow {
  validateToday(from);
  validateToday(through);
  validateToday(today);
  if (through > today)
    throw new RangeError(
      `through is after today. Today is ${today} in Jakarta; use that or earlier.`,
    );
  if (from > today)
    throw new RangeError(`from is after today. Today is ${today} in Jakarta; use that or earlier.`);
  if (from > through)
    throw new RangeError(`from ${from} is after through ${through}. Put the earlier date in from.`);
  const days = dayCount(from, through);
  if (days > MAX_RANGE_DAYS)
    throw new RangeError(`The range is ${days} days. Choose at most ${MAX_RANGE_DAYS}.`);

  const label = `${periodName({ period: "custom", from, through })}, ${formatDateRange(from, through)}`;
  return {
    period: "custom",
    from,
    through,
    ...jakartaBounds(from, through),
    label,
    partial: false,
  };
}

function jakartaBounds(from: string, through: string) {
  return {
    fromMs: Date.parse(`${from}T00:00:00+07:00`),
    beforeMs: Date.parse(`${shiftDays(through, 1)}T00:00:00+07:00`),
  };
}

function sourceLabel(parserId: string): string {
  if (parserId.startsWith("ingest:")) return parserId.slice("ingest:".length);
  return parserId;
}

function byAmountUngroupedLast(
  a: { groupId: GroupId | null; amountMinor: number },
  b: { groupId: GroupId | null; amountMinor: number },
): number {
  if (a.groupId === null) return 1;
  if (b.groupId === null) return -1;
  return b.amountMinor - a.amountMinor;
}

export function buildPeriodReport(
  allTransactions: readonly Transaction[],
  payees: ReadonlyMap<string, GroupId>,
  window: PeriodWindow,
  rules: SpendingPolicy = defaultPolicy,
): PeriodReport {
  let usualSpentMinor: number | null = null;
  if (window.period === "monthly") {
    const monthSummary = summarizeMonth(
      [...allTransactions],
      payees,
      window.through.slice(0, 7),
      Number(window.through.slice(8, 10)),
    );
    usualSpentMinor = monthSummary.usualSpentMinor;
  }

  const inWindow = allTransactions
    .filter((tx) => tx.occurredAt >= window.fromMs && tx.occurredAt < window.beforeMs)
    .sort((a, b) => b.occurredAt - a.occurredAt || b._id.localeCompare(a._id));

  let spentMinor = 0;
  let paymentsMinor = 0;
  let refundsMinor = 0;
  let idrCount = 0;
  const otherMap = new Map<string, { currency: string; netMinor: number; count: number }>();
  const groupMap = new Map<
    GroupId | null,
    { groupId: GroupId | null; label: string; amountMinor: number; count: number }
  >();
  const rows: ExportTransactionRow[] = [];

  for (const tx of inWindow) {
    const key = payeeKey(tx.counterparty);
    const groupId = payees.get(key) ?? null;
    const label = groupId === null ? ungroupedLabel : groupLabels[groupId];
    const incoming = tx.incoming === true;
    const counted = countsInSpent({ currency: tx.currency, group: groupId, incoming });
    const signed = tx.direction === "debit" ? tx.amountMinor : -tx.amountMinor;

    if (counted) {
      spentMinor += signed;
      if (tx.direction === "debit") paymentsMinor += tx.amountMinor;
      else refundsMinor += tx.amountMinor;
      idrCount++;
      const entry = groupMap.get(groupId) ?? { groupId, label, amountMinor: 0, count: 0 };
      entry.amountMinor += signed;
      entry.count++;
      groupMap.set(groupId, entry);
    } else if (tx.currency !== "IDR" && groupId !== "own" && !incoming) {
      const entry = otherMap.get(tx.currency) ?? {
        currency: tx.currency,
        netMinor: 0,
        count: 0,
      };
      entry.netMinor += signed;
      entry.count++;
      otherMap.set(tx.currency, entry);
    }

    rows.push({
      id: tx._id,
      localDate: jakartaDate(tx.occurredAt),
      counterparty: tx.counterparty,
      payeeKey: key,
      groupId,
      groupLabel: label,
      direction: tx.direction,
      amountMinor: tx.amountMinor,
      currency: tx.currency,
      incoming,
      countsInSpent: counted,
      source: sourceLabel(tx.parserId),
    });
  }

  const orderedGroups = [...groupMap.values()].sort(byAmountUngroupedLast);

  return {
    period: window.period,
    from: window.from,
    through: window.through,
    label: window.label,
    partial: window.partial,
    timeZone: "Asia/Jakarta",
    amountUnit: "hundredths",
    idr: {
      spentMinor,
      paymentsMinor,
      refundsMinor,
      usualSpentMinor,
      sign: signLevel(spentMinor, usualSpentMinor, rules),
      count: idrCount,
    },
    otherCurrencies: [...otherMap.values()].sort((a, b) => a.currency.localeCompare(b.currency)),
    groups: orderedGroups,
    transactions: rows,
  };
}

/**
 * What the PDF shows: IDR payments that count toward spending, nothing else. Refunds, incoming
 * money, My accounts transfers and other currencies stay out of the total, the categories and the
 * list. The other formats keep them.
 */
export function pdfView(report: PeriodReport): {
  totalMinor: number;
  groups: PeriodReport["groups"];
  rows: PeriodReport["transactions"];
} {
  const rows = report.transactions.filter((row) => row.direction === "debit" && row.countsInSpent);
  const groupMap = new Map<GroupId | null, PeriodReport["groups"][number]>();
  let totalMinor = 0;
  for (const row of rows) {
    totalMinor += row.amountMinor;
    const group = groupMap.get(row.groupId) ?? {
      groupId: row.groupId,
      label: row.groupLabel,
      amountMinor: 0,
      count: 0,
    };
    group.amountMinor += row.amountMinor;
    group.count++;
    groupMap.set(row.groupId, group);
  }
  return { totalMinor, groups: [...groupMap.values()].sort(byAmountUngroupedLast), rows };
}

function paceLine(report: PeriodReport): string | null {
  const gap = signGap(report.idr.spentMinor, report.idr.usualSpentMinor);
  if (report.idr.usualSpentMinor === null || gap === null) return null;
  const status =
    report.idr.sign === "far"
      ? "Jauh di atas"
      : report.idr.sign === "above"
        ? "Di atas"
        : `${formatRupiah(Math.abs(gap))} ${gap >= 0 ? "di atas" : "di bawah"}`;
  return `• Dibanding biasanya: ${status} (biasanya ${formatRupiah(report.idr.usualSpentMinor)})`;
}

/** WhatsApp text. With `transactionRows`, the transaction list follows the summary. */
export function formatWhatsAppReport(
  report: PeriodReport,
  options: { transactionRows?: number } = {},
): string {
  const lines: string[] = [
    `*Fud · ${report.label}*`,
    `Pengeluaran: *${formatRupiah(report.idr.spentMinor)}* (${report.idr.count} transaksi Rupiah)`,
  ];
  if (report.idr.refundsMinor > 0) {
    lines.push(
      `• Pembayaran: ${formatRupiah(report.idr.paymentsMinor)} · Refund: ${formatRupiah(report.idr.refundsMinor)}`,
    );
  }
  const pace = paceLine(report);
  if (pace) lines.push(pace);

  if (report.groups.length > 0) {
    lines.push("", "*Grup teratas*");
    for (const group of report.groups.slice(0, 6)) {
      const share =
        report.idr.spentMinor > 0
          ? ` (${Math.round((group.amountMinor / report.idr.spentMinor) * 100)}%)`
          : "";
      lines.push(`• ${group.label}: ${formatRupiah(group.amountMinor)}${share}`);
    }
  }

  if (report.otherCurrencies.length > 0) {
    lines.push("", "*Mata uang lain (tidak termasuk total Rupiah)*");
    for (const entry of report.otherCurrencies) {
      lines.push(`• ${formatCurrency(entry.netMinor, entry.currency)} (${entry.count})`);
    }
  }

  if (options.transactionRows !== undefined) {
    const { transactions } = report;
    lines.push("", `*Daftar transaksi (${transactions.length})*`);
    if (transactions.length === 0) lines.push("Tidak ada transaksi.");
    for (const row of transactions.slice(0, options.transactionRows)) {
      const sign = row.direction === "credit" ? "+" : "";
      const note = row.countsInSpent ? "" : ` (${rowStatus(row)})`;
      lines.push(
        `${formatDay(row.localDate, false)} · ${row.counterparty} · ${row.groupLabel} · ${sign}${formatCurrency(row.amountMinor, row.currency)}${note}`,
      );
    }
    if (transactions.length > options.transactionRows)
      lines.push(`+${transactions.length - options.transactionRows} transaksi lainnya di file`);
  }

  return lines.join("\n");
}

function escapeCsvCell(value: string, neutralizeFormula = false): string {
  const safe = neutralizeFormula && /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  if (/[",\r\n]/.test(safe)) return `"${safe.replaceAll('"', '""')}"`;
  return safe;
}

export function rowStatus(row: PeriodReport["transactions"][number]): string {
  if (row.countsInSpent) return "Dihitung";
  if (row.incoming) return "Uang masuk";
  return row.groupId === "own" ? groupLabels.own : "Mata uang lain";
}

export const csvHeader = [
  "Tanggal (WIB)",
  "Penerima",
  "Grup",
  "Arah",
  "Jumlah",
  "Mata uang",
  "Status",
  "Sumber",
] as const;

export function directionLabel(row: PeriodReport["transactions"][number]): string {
  return row.direction === "debit" ? "Keluar" : "Masuk";
}

export function formatCsvReport(report: PeriodReport): string {
  const lines = [csvHeader.join(",")];
  for (const row of report.transactions) {
    lines.push(
      [
        escapeCsvCell(row.localDate),
        escapeCsvCell(row.counterparty, true),
        escapeCsvCell(row.groupLabel, true),
        escapeCsvCell(directionLabel(row)),
        escapeCsvCell((row.amountMinor / 100).toFixed(2)),
        escapeCsvCell(row.currency),
        escapeCsvCell(rowStatus(row)),
        escapeCsvCell(row.source, true),
      ].join(","),
    );
  }
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}
