import { getContext, setContext } from "svelte";
import type { GroupId } from "../../../domain/groups";
import type { createSaves, TransactionDelete } from "./saves.svelte";
import type { MonthData, RepeatingPaymentEnd } from "../../../app/month";
import { standing as standingOf } from "../../../app/standing";
import { formatUnsignedAmount } from "../../../app/money";
import type { Live } from "../record-types";
export type { Live, PayeeData } from "../record-types";

export type Nota = {
  live: Omit<Live, "data">;
  data: MonthData | null | undefined;
  pendingGroups: ReadonlyMap<string, GroupId | null>;
  historyPending: boolean;
  wide: boolean;

  showMonth: (month: string) => void;
  selectMonth: (month: string) => void;
  monthHref: (month: string) => string;
  href: (screen: import("./navigation").Screen) => string;
  openPayee: (name: string, transaction?: MonthData["transactions"][number]) => void;
  selectedTransaction?: MonthData["transactions"][number];
  payeeHref: (name: string) => string;
  saveGroup: ReturnType<typeof createSaves>["save"];
  undo: ReturnType<typeof createSaves>["undo"];
  deleteTransaction: (transaction: TransactionDelete) => void;
  deleting: (id: string) => boolean;
  closePayee: () => void;
  endPayment: (payment: RepeatingPaymentEnd) => void;
  ending: (payment: RepeatingPaymentEnd) => boolean;
};

const notaKey = Symbol("nota");
export function setNota(nota: Nota) {
  setContext(notaKey, nota);
}
export function getNota(): Nota {
  const nota = getContext<Nota | undefined>(notaKey);
  if (!nota) throw new Error("Nota screens render inside the Nota shell.");
  return nota;
}
export const ink = (group: GroupId | null) => ({ "--ink-g": `var(--g-${group ?? "none"})` });

export const cx = (...names: (string | false | null | undefined)[]) =>
  names.filter(Boolean).join(" ");

export { categoryLabel, groupLabel } from "../../../app/groupLabel";
export function ago(now: number, time: number) {
  const minutes = Math.round((now - time) / 60_000);
  if (minutes < 2) return "baru saja";
  if (minutes < 60) return `${minutes} menit lalu`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} jam lalu`;
  const days = Math.round(hours / 24);
  return days === 1 ? "kemarin" : `${days} hari lalu`;
}

const jakartaClock = new Intl.DateTimeFormat("en-GB", {
  hour: "2-digit",
  minute: "2-digit",
  timeZone: "Asia/Jakarta",
});
export function clock(time: number) {
  return jakartaClock.format(time);
}

export function daysUntil(today: string, date: string) {
  return Math.round((Date.parse(date) - Date.parse(today)) / 86_400_000);
}

export function standing(...args: Parameters<typeof standingOf>) {
  const result = standingOf(...args);
  const labels: Record<string, string> = {
    "No usual yet": "Belum ada pembanding",
    "Usually nothing by now": "Biasanya belum ada pengeluaran",
    "Nothing yet": "Belum ada pengeluaran",
    "At usual": "Sesuai kebiasaan",
  };
  return {
    ...result,
    text:
      labels[result.text] ??
      result.text
        .replace("under usual", "di bawah kebiasaan")
        .replace("above usual", "di atas kebiasaan"),
  };
}

/** The month against its usual, as a signed difference. Null when no usual exists. */
export function verdict(
  amountMinor: number,
  usualMinor: number | null,
  rules?: Parameters<typeof standingOf>[3],
) {
  const result = standing(amountMinor, usualMinor, false, rules);
  if (result.text === "Belum ada pembanding") return null;
  const { gap, level, text } = result;
  if (gap === null) return { text, level };
  if (gap === 0) return { text: "Sama dengan biasanya", level };
  return {
    text: `${formatUnsignedAmount(Math.abs(gap))} ${gap > 0 ? "di atas" : "di bawah"} biasanya`,
    level,
  };
}
