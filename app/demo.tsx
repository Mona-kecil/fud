"use client";

import { useMemo, useSyncExternalStore } from "react";
import { useSearchParams } from "next/navigation";
import { groups, type GroupId } from "../domain/groups";
import { suggestGroup } from "../domain/groupSuggestion";
import type { GrabTrip } from "../domain/grab";
import {
  defaultPreferences,
  readPreferencesInput,
  type OwnerPreferences,
} from "../domain/preferences";
import type { InboundEmail } from "../domain/model";
import {
  groupsAgainstUsual,
  monthEnd,
  repeatingPayments,
  summarizeMonth,
  summarizePayee,
  summarizeTrends,
} from "../domain/spendingRules";
import {
  monthQueryArgs,
  payeeKey,
  shiftMonth,
  shownMonth,
  type RepeatingPaymentEnd,
} from "./month";
import type { Live, PayeeData } from "./nota/context";
import { Nota } from "./nota/nota";

const today = "2026-10-24";
const currentMonth = today.slice(0, 7);
const now = Date.parse(`${today}T12:00:00+07:00`);
const storageKey = "fud.demo.v1";
const listeners = new Set<() => void>();
const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
};
const snapshot = () => sessionStorage.getItem(storageKey);
const serverSnapshot = () => null;

// These names, amounts and places are invented; no private record supplies the demo.
const samplePayees: readonly {
  name: string;
  amount: number;
  day: number;
  group: GroupId | null;
  trip?: GrabTrip;
  currency?: string;
  direction?: "credit";
}[] = [
  { name: "LANTERN HOUSE RENT", amount: 240_000_000, day: 2, group: "rent" },
  { name: "CEDAR INTERNET", amount: 35_000_000, day: 5, group: "bills" },
  { name: "KOPI LANTERN", amount: 4_200_000, day: 7, group: "food" },
  { name: "MAPLE MARKET", amount: 23_500_000, day: 9, group: "groceries" },
  {
    name: "GRAB* A-FICTION",
    amount: 3_600_000,
    day: 11,
    group: "transport",
    trip: { kind: "ride", from: "Lantern Gate", to: "Maple Court" },
  },
  { name: "WILLOW BOOKS", amount: 8_500_000, day: 14, group: null },
  { name: "NASI BLOSSOM", amount: 5_800_000, day: 18, group: null },
  { name: "MY SAMPLE SAVINGS", amount: 100_000_000, day: 20, group: "own" },
  { name: "SAMPLE CLOUD", amount: 499, day: 21, group: "bills", currency: "USD" },
  { name: "MAPLE MARKET", amount: 1_500_000, day: 22, group: "groceries", direction: "credit" },
];
const transactions = Array.from({ length: 7 }, (_, offset) => {
  const month = shiftMonth(currentMonth, offset - 6);
  return samplePayees.map((payee, index) => ({
    _id: `demo-${month}-${index}`,
    _creationTime: Date.parse(
      `${index === 0 && offset < 6 ? currentMonth : month}-${String(index === 0 && offset < 6 ? 23 : payee.day).padStart(2, "0")}T12:05:00+07:00`,
    ),
    emailId: `demo-email-${month}-${index}`,
    parserId: "demo",
    counterparty: payee.name,
    occurredAt: Date.parse(`${month}-${String(payee.day).padStart(2, "0")}T12:00:00+07:00`),
    amountMinor: payee.amount + (payee.group === "food" ? offset * 100_000 : 0),
    currency: payee.currency ?? "IDR",
    direction: payee.direction ?? ("debit" as const),
    ...(payee.trip ? { trip: payee.trip } : {}),
  }));
}).flat();

const emails: InboundEmail[] = transactions
  .slice(-3)
  .reverse()
  .map((transaction) => ({
    _id: transaction.emailId,
    _creationTime: 0,
    gmailMessageId: `sample-${transaction._id}`,
    from: "Fictional receipts <receipts@example.invalid>",
    subject: `Sample receipt · ${transaction.counterparty}`,
    receivedAt: transaction.occurredAt,
    parse: { status: "parsed", transactionId: transaction._id },
  }));

function readEdits(raw: string | null) {
  const payees = new Map<string, GroupId>(
    samplePayees.flatMap(({ name, group }) => (group ? [[payeeKey(name), group]] : [])),
  );
  const ends = new Map<string, number>();
  let preferences: OwnerPreferences = { ...defaultPreferences, onboarded: true };
  if (!raw) return { payees, ends, preferences };
  try {
    const value: unknown = JSON.parse(raw);
    if (typeof value !== "object" || value === null) return { payees, ends, preferences };
    if (
      "preferences" in value &&
      typeof value.preferences === "object" &&
      value.preferences !== null
    ) {
      const saved = value.preferences;
      if ("bigThresholdMinor" in saved && "groups" in saved) {
        const input = readPreferencesInput({
          bigThresholdMinor: saved.bigThresholdMinor,
          groups: saved.groups,
        });
        if (input)
          preferences = {
            ...input,
            onboarded: !("onboarded" in saved) || saved.onboarded !== false,
          };
      }
    }
    if ("groups" in value && Array.isArray(value.groups))
      for (const entry of value.groups) {
        if (!Array.isArray(entry) || typeof entry[0] !== "string") continue;
        const group = groups.find(({ id }) => id === entry[1]);
        if (group) payees.set(entry[0], group.id);
        else if (entry[1] === null) payees.delete(entry[0]);
      }
    if ("ends" in value && Array.isArray(value.ends))
      for (const entry of value.ends) {
        if (Array.isArray(entry) && typeof entry[0] === "string" && typeof entry[1] === "number")
          ends.set(entry[0], entry[1]);
      }
  } catch {
    /* A stale browser edit starts again with the sample. */
  }
  return { payees, ends, preferences };
}

export function Demo() {
  const params = useSearchParams();
  const raw = useSyncExternalStore(subscribe, snapshot, serverSnapshot);
  const { payees, ends, preferences } = useMemo(() => readEdits(raw), [raw]);
  const month = shownMonth(params.get("month"), currentMonth);
  const { throughDay } = monthQueryArgs(month, today);
  const summary = summarizeMonth(
    transactions,
    payees,
    month,
    throughDay,
    preferences.bigThresholdMinor,
  );
  const suggestions = [
    ...new Set(
      summary.transactions
        .filter(({ group }) => group === null)
        .map(({ counterparty }) => payeeKey(counterparty)),
    ),
  ].flatMap((name) => {
    const group = suggestGroup(name, payees);
    return group ? [{ name, group }] : [];
  });
  const persist = (nextPreferences = preferences) => {
    sessionStorage.setItem(
      storageKey,
      JSON.stringify({
        groups: samplePayees.map(({ name }) => [
          payeeKey(name),
          payees.get(payeeKey(name)) ?? null,
        ]),
        ends: [...ends],
        preferences: nextPreferences,
      }),
    );
    for (const listener of listeners) listener();
  };
  const live: Live = {
    preferences,
    setPreferences: async (input) => {
      const next = { ...input, onboarded: true };
      persist(next);
      return next;
    },
    demo: {
      reset: () => {
        sessionStorage.removeItem(storageKey);
        for (const listener of listeners) listener();
      },
    },
    now,
    today,
    month,
    currentMonth,
    data: {
      ...summary,
      earliestMonth: shiftMonth(currentMonth, -6),
      suggestions,
      against: groupsAgainstUsual(transactions, payees, month, throughDay),
      repeating: repeatingPayments(transactions, payees, monthEnd(month, throughDay), ends),
    },
    trends: summarizeTrends(transactions, payees, today, undefined, preferences.bigThresholdMinor),
    emails,
    latestEmailAt: emails[0].receivedAt,
    unseen: new Set(),
    markSeen: () => {},
    usePayee: (name, date): PayeeData | null => {
      const rows = transactions.filter(({ counterparty }) => payeeKey(counterparty) === name);
      if (!rows.length) return null;
      const group = payees.get(name) ?? null;
      return {
        ...summarizePayee(rows, group, date, preferences.bigThresholdMinor),
        name,
        counterparty: rows[0].counterparty,
        suggestedGroup: suggestGroup(name, payees),
      };
    },
    setPayeeGroup: async (counterparty, group) => {
      const name = payeeKey(counterparty);
      if (group === null) payees.delete(name);
      else payees.set(name, group);
      persist();
    },
    endRepeatingPayment: async ({ counterparty, currency, lastPaidAt }: RepeatingPaymentEnd) => {
      ends.set(JSON.stringify([payeeKey(counterparty), currency]), lastPaidAt);
      persist();
    },
  };
  return <Nota live={live} />;
}
