import { z } from "zod";
import type { GroupId } from "./groups";
import type { Transaction } from "./model";
import { compact } from "./money";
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
  monthStart,
  signGap,
  signLevel,
  summarizeMonth,
  validateToday,
} from "./spendingRules";

const DAY_MS = 24 * 60 * 60 * 1000;

const exportPeriods = ["weekly", "biweekly", "monthly"] as const;
export const exportPeriod = z.enum(exportPeriods);
export type ExportPeriod = z.infer<typeof exportPeriod>;

const exportFormats = ["whatsapp", "csv", "json", "svg"] as const;
export const exportFormat = z.enum(exportFormats);

export const reportFormat = z.enum(["pdf", "xlsx", "csv", "json"]);
export type ReportFormat = z.infer<typeof reportFormat>;

export type PeriodWindow = {
  period: ExportPeriod;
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
  period: ExportPeriod;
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

export const periodNames: Record<ExportPeriod, string> = {
  weekly: "Mingguan",
  biweekly: "Dua mingguan",
  monthly: "Bulanan",
};

export function reportFilename(
  report: Pick<PeriodReport, "period" | "from" | "through" | "partial">,
  extension: string,
): string {
  const slug = periodNames[report.period].toLowerCase().replaceAll(" ", "-");
  const until = report.partial ? `-sampai-${report.through}` : "";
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
    : `${periodNames[period]}, ${range}`;

  return {
    period,
    from,
    through,
    fromMs: Date.parse(`${from}T00:00:00+07:00`),
    beforeMs: Date.parse(`${shiftDays(through, 1)}T00:00:00+07:00`),
    label,
    partial,
  };
}

function sourceLabel(parserId: string): string {
  if (parserId.startsWith("ingest:")) return parserId.slice("ingest:".length);
  return parserId;
}

export function buildPeriodReport(
  allTransactions: readonly Transaction[],
  payees: ReadonlyMap<string, GroupId>,
  options: {
    period: ExportPeriod;
    anchorDate: string;
    today: string;
    rules?: SpendingPolicy;
  },
): PeriodReport {
  const window = periodWindow(options.period, options.anchorDate, options.today);
  const rules = options.rules ?? defaultPolicy;

  let usualSpentMinor: number | null = null;
  if (options.period === "monthly") {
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

  const orderedGroups = [...groupMap.values()].sort((a, b) => {
    if (a.groupId === null) return 1;
    if (b.groupId === null) return -1;
    return b.amountMinor - a.amountMinor;
  });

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

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

export function formatSvgCard(report: PeriodReport): string {
  const topGroups = report.groups.filter((g) => g.amountMinor > 0).slice(0, 6);
  const maxGroup = Math.max(...topGroups.map((g) => g.amountMinor), 1);
  const barRows = topGroups
    .map((group, index) => {
      const y = 520 + index * 112;
      const width = Math.max(16, Math.round((group.amountMinor / maxGroup) * 620));
      return [
        `<text x="80" y="${y}" font-size="30" font-weight="600" fill="#1f1d1a">${escapeXml(group.label)}</text>`,
        `<text x="1000" y="${y}" font-size="30" font-weight="600" text-anchor="end" fill="#1f1d1a">${escapeXml(compact(group.amountMinor))}</text>`,
        `<rect x="80" y="${y + 20}" width="920" height="22" rx="11" fill="#ebe6dd" />`,
        `<rect x="80" y="${y + 20}" width="${Math.round((width / 620) * 920)}" height="22" rx="11" fill="#1f1d1a" />`,
      ].join("\n");
    })
    .join("\n");

  const emptyNote =
    topGroups.length === 0
      ? `<text x="80" y="560" font-size="32" fill="#6f6a61">No IDR spending recorded in this period.</text>`
      : "";

  const rightStatLabel = report.idr.usualSpentMinor !== null ? "Usual by now" : "Refunds";
  const rightStatValue =
    report.idr.usualSpentMinor !== null
      ? compact(report.idr.usualSpentMinor)
      : compact(report.idr.refundsMinor);

  return [
    `<svg xmlns="http://www.w3.org/2000/svg" width="1080" height="1350" viewBox="0 0 1080 1350">`,
    `<rect width="1080" height="1350" fill="#f7f4ee" />`,
    `<rect x="44" y="44" width="992" height="1262" rx="36" fill="#fffdf9" stroke="#e4ddd2" stroke-width="2" />`,
    `<g font-family="system-ui, -apple-system, sans-serif">`,
    `<text x="80" y="132" font-size="28" font-weight="600" letter-spacing="2" fill="#6f6a61">FUD SPENDING REPORT</text>`,
    `<text x="80" y="180" font-size="34" font-weight="600" fill="#1f1d1a">${escapeXml(report.label)}</text>`,
    `<text x="80" y="295" font-size="84" font-weight="700" fill="#1f1d1a">${escapeXml(compact(report.idr.spentMinor))}</text>`,
    `<text x="80" y="346" font-size="28" fill="#6f6a61">${escapeXml(formatRupiah(report.idr.spentMinor))} · ${report.idr.count} IDR transactions</text>`,
    `<rect x="80" y="384" width="444" height="86" rx="18" fill="#f3efe7" />`,
    `<text x="108" y="418" font-size="22" fill="#6f6a61">Payments</text>`,
    `<text x="108" y="454" font-size="30" font-weight="700" fill="#1f1d1a">${escapeXml(compact(report.idr.paymentsMinor))}</text>`,
    `<rect x="556" y="384" width="444" height="86" rx="18" fill="#f3efe7" />`,
    `<text x="584" y="418" font-size="22" fill="#6f6a61">${escapeXml(rightStatLabel)}</text>`,
    `<text x="584" y="454" font-size="30" font-weight="700" fill="#1f1d1a">${escapeXml(rightStatValue)}</text>`,
    barRows,
    emptyNote,
    `<text x="80" y="1256" font-size="24" fill="#8b857b">Asia/Jakarta · Excludes My accounts, incoming money &amp; non-IDR currencies</text>`,
    `</g>`,
    `</svg>`,
  ].join("\n");
}
