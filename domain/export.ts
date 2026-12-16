import { z } from "zod";
import { groups, type GroupId } from "./groups";
import type { Transaction } from "./model";
import { compact } from "./money";
import { payeeKey } from "./payee";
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
const groupLabels = new Map<GroupId, string>(groups.map(({ id, label }) => [id, label]));

const exportPeriods = ["weekly", "biweekly", "monthly"] as const;
export const exportPeriod = z.enum(exportPeriods);
export type ExportPeriod = z.infer<typeof exportPeriod>;

const exportFormats = ["whatsapp", "csv", "json", "svg", "png", "xlsx", "pdf"] as const;
export const exportFormat = z.enum(exportFormats);
export type ExportFormat = z.infer<typeof exportFormat>;

export type PeriodWindow = {
  period: ExportPeriod;
  from: string;
  through: string;
  fromMs: number;
  beforeMs: number;
  label: string;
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

export function periodWindow(period: ExportPeriod, anchorDate: string): PeriodWindow {
  validateToday(anchorDate);
  const beforeDate = shiftDays(anchorDate, 1);
  const beforeMs = Date.parse(`${beforeDate}T00:00:00+07:00`);
  if (period === "weekly") {
    const from = shiftDays(anchorDate, -6);
    return {
      period,
      from,
      through: anchorDate,
      fromMs: Date.parse(`${from}T00:00:00+07:00`),
      beforeMs,
      label: `Weekly (${from} to ${anchorDate})`,
    };
  }
  if (period === "biweekly") {
    const from = shiftDays(anchorDate, -13);
    return {
      period,
      from,
      through: anchorDate,
      fromMs: Date.parse(`${from}T00:00:00+07:00`),
      beforeMs,
      label: `Bi-weekly (${from} to ${anchorDate})`,
    };
  }
  const month = anchorDate.slice(0, 7);
  const from = `${month}-01`;
  return {
    period,
    from,
    through: anchorDate,
    fromMs: monthStart(month),
    beforeMs,
    label: `Monthly (${from} to ${anchorDate})`,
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
    rules?: SpendingPolicy;
  },
): PeriodReport {
  const window = periodWindow(options.period, options.anchorDate);
  const rules = options.rules ?? defaultPolicy;

  let usualSpentMinor: number | null = null;
  if (options.period === "monthly") {
    const monthSummary = summarizeMonth(
      [...allTransactions],
      payees,
      options.anchorDate.slice(0, 7),
      Number(options.anchorDate.slice(8, 10)),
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
    const label = groupId === null ? "Not grouped" : (groupLabels.get(groupId) ?? groupId);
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

function formatIdrFull(minor: number): string {
  const sign = minor < 0 ? "-" : "";
  const rupiah = Math.round(Math.abs(minor) / 100);
  return `${sign}Rp ${rupiah.toLocaleString("id-ID")}`;
}

export function formatCurrencyFull(minor: number, currency: string): string {
  if (currency === "IDR") return formatIdrFull(minor);
  const sign = minor < 0 ? "-" : "";
  return `${sign}${currency} ${(Math.abs(minor) / 100).toFixed(2)}`;
}

export function formatWhatsAppReport(report: PeriodReport): string {
  const lines: string[] = [
    `*Fud · ${report.label}*`,
    `Spent: *${formatIdrFull(report.idr.spentMinor)}* (${report.idr.count} IDR transactions)`,
  ];
  if (report.idr.refundsMinor > 0) {
    lines.push(
      `• Payments: ${formatIdrFull(report.idr.paymentsMinor)} · Refunds: ${formatIdrFull(report.idr.refundsMinor)}`,
    );
  }

  const gap = signGap(report.idr.spentMinor, report.idr.usualSpentMinor);
  if (report.idr.usualSpentMinor !== null && gap !== null) {
    const direction = gap >= 0 ? "above" : "below";
    const status =
      report.idr.sign === "far"
        ? "Far above usual"
        : report.idr.sign === "above"
          ? "Above usual"
          : `${formatIdrFull(Math.abs(gap))} ${direction} usual`;
    lines.push(`• Pace: ${status} (usual ${formatIdrFull(report.idr.usualSpentMinor)})`);
  }

  if (report.groups.length > 0) {
    lines.push("", "*Top groups*");
    for (const group of report.groups.slice(0, 6)) {
      const share =
        report.idr.spentMinor > 0
          ? ` (${Math.round((group.amountMinor / report.idr.spentMinor) * 100)}%)`
          : "";
      lines.push(`• ${group.label}: ${formatIdrFull(group.amountMinor)}${share}`);
    }
  }

  if (report.otherCurrencies.length > 0) {
    lines.push("", "*Other currencies (excluded from IDR Spent)*");
    for (const entry of report.otherCurrencies) {
      lines.push(`• ${formatCurrencyFull(entry.netMinor, entry.currency)} (${entry.count})`);
    }
  }

  return lines.join("\n");
}

function escapeCsvCell(value: string, neutralizeFormula = false): string {
  const safe = neutralizeFormula && /^[=+\-@\t\r]/.test(value) ? `'${value}` : value;
  if (/[",\r\n]/.test(safe)) return `"${safe.replaceAll('"', '""')}"`;
  return safe;
}

export function rowStatus(row: PeriodReport["transactions"][number]): string {
  if (row.countsInSpent) return "Counted";
  if (row.incoming) return "Incoming";
  return row.groupId === "own" ? "My accounts" : "Other currency";
}

export function formatCsvReport(report: PeriodReport): string {
  const header = [
    "Date (WIB)",
    "Payee",
    "Group",
    "Direction",
    "Amount",
    "Currency",
    "Status",
    "Source",
  ];
  const lines = [header.join(",")];
  for (const row of report.transactions) {
    const status = rowStatus(row);
    const amount = (row.amountMinor / 100).toFixed(2);
    lines.push(
      [
        escapeCsvCell(row.localDate),
        escapeCsvCell(row.counterparty, true),
        escapeCsvCell(row.groupLabel, true),
        escapeCsvCell(row.direction),
        escapeCsvCell(amount),
        escapeCsvCell(row.currency),
        escapeCsvCell(status),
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
    `<g font-family="Inter, system-ui, sans-serif">`,
    `<text x="80" y="132" font-size="28" font-weight="600" letter-spacing="2" fill="#6f6a61">FUD SPENDING REPORT</text>`,
    `<text x="80" y="180" font-size="34" font-weight="600" fill="#1f1d1a">${escapeXml(report.label)}</text>`,
    `<text x="80" y="295" font-size="84" font-weight="700" fill="#1f1d1a">${escapeXml(compact(report.idr.spentMinor))}</text>`,
    `<text x="80" y="346" font-size="28" fill="#6f6a61">${escapeXml(formatIdrFull(report.idr.spentMinor))} · ${report.idr.count} IDR transactions</text>`,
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
