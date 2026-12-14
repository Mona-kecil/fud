import { compareSpending, spendingSummary, shiftDate } from "../domain/spendingSummary";
import { countsInSpent, jakartaDate } from "../domain/spendingRules";
import { dayLabel, type MonthData, type MonthTransaction } from "./month";
import { netAmount } from "./money";
import { standing } from "./standing";
import type { GroupId } from "../domain/groups";

export const questions = [
  { id: "month", label: "Bulan ini lebih boros?" },
  { id: "week", label: "Bagaimana 7 hari terakhir?" },
  { id: "yesterday", label: "Kemarin habis berapa?" },
  { id: "category", label: "Paling banyak untuk apa?" },
  { id: "peak", label: "Hari termahal?" },
  { id: "refund", label: "Ada pengembalian dana?" },
] as const;
export type Question = (typeof questions)[number]["id"];

type AnswerData = Pick<MonthData, "transactions" | "spentMinor" | "usualSpentMinor" | "rules">;

export function answerSpending(
  id: Question,
  data: AnswerData,
  today: string,
  groupName: (id: GroupId | null) => string,
) {
  function answer(text: string, match?: (row: MonthTransaction) => boolean) {
    return {
      text,
      transactions: match
        ? data.transactions.filter((row) => countsInSpent(row) && match(row))
        : [],
    };
  }
  const summary = spendingSummary(data.transactions);
  if (!summary.count) return answer("Belum ada pengeluaran rupiah yang tercatat bulan ini.");
  switch (id) {
    case "month":
      return answer(monthAnswer(data, today));
    case "week": {
      const comparison = compareSpending(data.transactions, today, 7);
      const { from, before } = comparison.current;
      return answer(weekAnswer(comparison, groupName), (row) => {
        const date = jakartaDate(row.occurredAt);
        return date >= from && date < before;
      });
    }
    case "yesterday": {
      const yesterday = shiftDate(today, -1);
      const row = summary.days.find((day) => day.date === yesterday);
      return row
        ? answer(
            `${dayLabel(row.date)} · ${netAmount(row.spentMinor)}`,
            (item) => jakartaDate(item.occurredAt) === yesterday,
          )
        : answer("Tidak ada pengeluaran rupiah yang tercatat kemarin.");
    }
    case "category": {
      const first = summary.groups[0];
      return first.spentMinor > 0
        ? answer(
            `${groupName(first.group)} · ${netAmount(first.spentMinor)}`,
            (row) => row.group === first.group,
          )
        : answer("Tidak ada kategori dengan pengeluaran bersih di atas nol.");
    }
    case "peak": {
      const peak = summary.days.reduce((a, b) => (a.spentMinor >= b.spentMinor ? a : b));
      return peak.spentMinor > 0
        ? answer(
            `${dayLabel(peak.date)} · ${netAmount(peak.spentMinor)}`,
            (row) => jakartaDate(row.occurredAt) === peak.date,
          )
        : answer("Tidak ada hari dengan pengeluaran bersih di atas nol.");
    }
    case "refund":
      return summary.refundsMinor
        ? answer(
            `${netAmount(summary.refundsMinor)} dikembalikan dari ${netAmount(summary.paymentsMinor)} pembayaran.`,
            (row) => row.direction === "credit",
          )
        : answer("Belum ada pengembalian dana bulan ini.");
  }
}

function monthAnswer(data: AnswerData, today: string) {
  const usual = data.usualSpentMinor;
  const amount = data.spentMinor;
  if (usual == null)
    return `${netAmount(amount)} sejauh ini. Belum ada cukup riwayat untuk membandingkan.`;
  const { gap, text } = standing(amount, usual, false, data.rules);
  if (text === "At usual")
    return `Masih sesuai kebiasaan. Sampai ${dayLabel(today, false)}, pengeluaranmu ${netAmount(amount)}. Biasanya ${netAmount(usual)}.`;
  if (gap === null) return `${netAmount(amount)} sejauh ini. Biasanya belum ada pengeluaran.`;
  return `${netAmount(Math.abs(gap))} lebih ${gap > 0 ? "tinggi" : "rendah"} dari biasanya. Sampai ${dayLabel(today, false)}, pengeluaranmu ${netAmount(amount)}.`;
}

function weekAnswer(
  { current, previous, deltaMinor, changes }: ReturnType<typeof compareSpending>,
  groupName: (id: GroupId | null) => string,
) {
  if (deltaMinor === null) {
    return current.count
      ? `${netAmount(current.spentMinor)} sejak ${dayLabel(current.from, false)}. Tidak ada transaksi pembanding pada 7 hari sebelumnya.`
      : "Tidak ada pengeluaran rupiah yang tercatat dalam 7 hari terakhir.";
  }
  const change = changes.find((c) => Math.sign(c.deltaMinor) === Math.sign(deltaMinor));
  const direction = deltaMinor > 0 ? "naik" : "turun";
  const line =
    deltaMinor === 0
      ? "sama dengan 7 hari sebelumnya"
      : `${direction} ${netAmount(Math.abs(deltaMinor))} dari 7 hari sebelumnya`;
  return (
    `${netAmount(current.spentMinor)} sejak ${dayLabel(current.from, false)}, ${line} (${netAmount(previous.spentMinor)}).` +
    (change
      ? ` ${groupName(change.group)} ${direction} ${netAmount(Math.abs(change.deltaMinor))}.`
      : "")
  );
}
