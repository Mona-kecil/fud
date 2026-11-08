import { getContext, setContext } from "svelte";
import type { GroupId } from "../../../domain/groups";
import type { GroupSuggestion, Payee, RepeatingPaymentEnd } from "../../../app/month";
import { standing as standingOf } from "../../../app/standing";
import type { Live } from "../record-types";
export type { Live, PayeeData } from "../record-types";
export type { InboundEmail } from "../../../domain/model";
export type View = "tally" | "blocks";
export const views: readonly View[] = ["tally", "blocks"];
export type Tab = "month" | "trends" | "emails" | "settings";

export type Nota = {
  live: Live;
  pendingGroups: ReadonlyMap<string, GroupId | null>;
  historyPending: boolean;
  wide: boolean;
  tab: Tab;
  view: View;
  setView: (view: View) => void;
  // undefined shows every Group; null shows only Transactions without one.
  filter: GroupId | null | undefined;
  showGroup: (group: GroupId | null | undefined) => void;
  showMonth: (month: string, group?: GroupId | null) => void;
  selectMonth: (month: string) => void;
  monthHref: (month: string) => string;
  showTab: (tab: Tab) => void;
  openPayee: (name: string) => void;
  payeeHref: (name: string) => string;
  /** Opens the Group sheet: one Payee to change, or several to step through. */
  chooseGroups: (payees: Payee[], options?: SheetOptions) => void;
  saveGroup: (payee: Pick<Payee, "name" | "counterparty">, group: GroupId | null) => void;
  endPayment: (payment: RepeatingPaymentEnd) => void;
  ending: (payment: RepeatingPaymentEnd) => boolean;
};

export type SheetOptions = {
  remove?: boolean;
  period?: string;
  suggestions?: readonly GroupSuggestion[];
};

/** The open month. Month screens render only once it has loaded. */
export function useMonth() {
  const { live } = getNota();
  if (!live.data) throw new Error("Month slips render after the month loads.");
  return live.data;
}

const notaKey = Symbol("nota");
export function setNota(nota: Nota) {
  setContext(notaKey, nota);
}
export function getNota(): Nota {
  const nota = getContext<Nota | undefined>(notaKey);
  if (!nota) throw new Error("Nota screens render inside the Nota shell.");
  return nota;
}
export const useNota = getNota;
export const ink = (group: GroupId | null) => ({ "--ink-g": `var(--g-${group ?? "none"})` });

export const cx = (...names: (string | false | null | undefined)[]) =>
  names.filter(Boolean).join(" ");

const groupLabels: Record<GroupId, string> = {
  food: "Makan & minum",
  groceries: "Belanja dapur",
  transport: "Transportasi",
  shopping: "Belanja",
  personal: "Perawatan diri",
  entertainment: "Hiburan",
  subscriptions: "Langganan",
  bills: "Tagihan",
  rent: "Tempat tinggal",
  insurance: "Asuransi",
  health: "Kesehatan",
  travel: "Perjalanan",
  education: "Pendidikan",
  gifts: "Hadiah & donasi",
  fees: "Biaya & pajak",
  wallets: "Tunai & dompet digital",
  people: "Orang lain",
  own: "Rekening sendiri",
  other: "Lainnya",
};
export const groupLabel = (group: GroupId | null) =>
  group === null ? "Belum dikelompokkan" : groupLabels[group];

export function ago(now: number, time: number) {
  const minutes = Math.round((now - time) / 60_000);
  if (minutes < 2) return "baru saja";
  if (minutes < 60) return `${minutes} menit lalu`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} jam lalu`;
  const days = Math.round(hours / 24);
  return days === 1 ? "kemarin" : `${days} hari lalu`;
}

export function clock(time: number) {
  return new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "Asia/Jakarta",
  }).format(time);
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
