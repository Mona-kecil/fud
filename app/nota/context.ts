"use client";

import { createContext, useContext, type CSSProperties } from "react";
import type { FunctionReturnType } from "convex/server";
import type { api } from "../../convex/_generated/api";
import { groups, type GroupId } from "../../convex/groups";
import type { GroupSuggestion, MonthData, Payee, RepeatingPaymentEnd, TrendsData } from "../month";
import type { PushSettings } from "../push-control";

// Two ways to read the Groups slip: each Group against its usual, or blocks sized by share.
export type View = "tally" | "blocks";
export const views: readonly View[] = ["tally", "blocks"];

export type Tab = "month" | "trends" | "emails";
export type PayeeData = NonNullable<FunctionReturnType<typeof api.spending.payee>>;
export type InboundEmail = FunctionReturnType<typeof api.inboundEmails.recent>[number];

/** What the screens read and write. Convex fills it in the app; tests fill it with fixtures. */
export type Live = {
  alerts?: PushSettings;
  now: number;
  today: string;
  month: string;
  currentMonth: string;
  // undefined while loading, null when the record is unavailable.
  data: MonthData | null | undefined;
  trends: TrendsData | null | undefined;
  emails: InboundEmail[] | null | undefined;
  latestEmailAt: number | null | undefined;
  usePayee: (name: string, today: string) => PayeeData | null | undefined;
  unseen: ReadonlySet<string>;
  markSeen: (id: string) => void;
  setPayeeGroup: (counterparty: string, group: GroupId | null) => Promise<unknown>;
  endRepeatingPayment: (payment: RepeatingPaymentEnd) => Promise<unknown>;
};

export type Nota = {
  live: Live;
  wide: boolean;
  tab: Tab;
  view: View;
  setView: (view: View) => void;
  // undefined shows every Group; null shows only Transactions without one.
  filter: GroupId | null | undefined;
  showGroup: (group: GroupId | null | undefined) => void;
  showMonth: (month: string, group?: GroupId | null) => void;
  showTab: (tab: Tab) => void;
  openPayee: (name: string) => void;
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
  const { live } = useNota();
  if (!live.data) throw new Error("Month slips render after the month loads.");
  return live.data;
}

export const NotaContext = createContext<Nota | null>(null);

export function useNota() {
  const nota = useContext(NotaContext);
  if (!nota) throw new Error("Nota screens render inside the Nota shell.");
  return nota;
}

/** The CSS defines --g-<id> per scheme; a component reads its Group's ink as --ink-g. */
export const ink = (group: GroupId | null): CSSProperties =>
  ({ "--ink-g": `var(--g-${group ?? "none"})` }) as CSSProperties;

export const cx = (...names: (string | false | null | undefined)[]) =>
  names.filter(Boolean).join(" ");

export const groupLabel = (group: GroupId | null) =>
  groups.find(({ id }) => id === group)?.label ?? "Not grouped";

export function ago(now: number, time: number) {
  const minutes = Math.round((now - time) / 60_000);
  if (minutes < 2) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} h ago`;
  const days = Math.round(hours / 24);
  return days === 1 ? "yesterday" : `${days} days ago`;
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
