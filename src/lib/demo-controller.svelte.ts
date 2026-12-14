import { groups, type GroupId } from "../../domain/groups";
import { resolveCategories } from "../../domain/groupSuggestion";
import type { GrabTrip } from "../../domain/grab";
import {
  defaultPreferences,
  readPreferencesInput,
  type OwnerPreferences,
} from "../../domain/preferences";

import { monthOverview } from "../../domain/monthOverview";
import { summarizePayee, summarizeTrends } from "../../domain/spendingRules";
import {
  monthQueryArgs,
  payeeKey,
  shiftMonth,
  shownMonth,
  type RepeatingPaymentEnd,
} from "../../app/month";
import type { Live, PayeeData } from "./record-types";

const today = "2026-10-24";
const currentMonth = today.slice(0, 7);
const now = Date.parse(`${today}T12:00:00+07:00`);
const storageKey = "fud.demo.v1";
// These names, amounts and places are invented; no private record supplies the demo.
const samplePayees: readonly {
  name: string;
  amount: number;
  day: number;
  latest?: string;
  group: GroupId | null;
  trip?: GrabTrip;
  bankTransfer?: true;
  incoming?: true;
  currency?: string;
  direction?: "credit";
}[] = [
  { name: "LANTERN HOUSE RENT", amount: 240_000_000, day: 2, group: "rent" },
  { name: "CEDAR INTERNET", amount: 35_000_000, day: 5, group: "bills" },
  { name: "KOPI LANTERN", amount: 4_200_000, day: 7, latest: "24T10:25", group: "food" },
  { name: "MAPLE MARKET", amount: 23_500_000, day: 9, latest: "23T18:15", group: "groceries" },
  {
    name: "GRAB* A-FICTION",
    amount: 3_600_000,
    day: 11,
    latest: "24T08:35",
    group: "transport",
    trip: { kind: "ride", from: "Lantern Gate", to: "Maple Court" },
  },
  { name: "WILLOW BOOKS", amount: 8_500_000, day: 14, latest: "19T15:30", group: null },
  { name: "NASI BLOSSOM", amount: 5_800_000, day: 18, group: null },
  { name: "MY SAMPLE SAVINGS", amount: 100_000_000, day: 20, group: "own", bankTransfer: true },
  { name: "SAMPLE CLOUD", amount: 499, day: 21, group: "bills", currency: "USD" },
  { name: "MAPLE MARKET", amount: 1_500_000, day: 22, group: "groceries", direction: "credit" },
  {
    name: "TERRY SAMPLE",
    amount: 12_500_000,
    day: 18,
    group: null,
    incoming: true,
    direction: "credit",
  },
];
const transactions = Array.from({ length: 7 }, (_, offset) => {
  const month = shiftMonth(currentMonth, offset - 6);
  return samplePayees
    .filter((payee) => !payee.incoming || month === currentMonth)
    .map((payee, index) => {
      const time =
        (month === currentMonth && payee.latest) || `${String(payee.day).padStart(2, "0")}T12:00`;
      const occurredAt = Date.parse(`${month}-${time}:00+07:00`);
      return {
        _id: `demo-${month}-${index}`,
        _creationTime:
          index === 0 && offset < 6
            ? Date.parse(`${currentMonth}-23T12:05:00+07:00`)
            : occurredAt + 300_000,
        emailId: `demo-email-${month}-${index}`,
        parserId: "demo",
        counterparty: payee.name,
        occurredAt,
        amountMinor: payee.amount + (payee.group === "food" ? offset * 100_000 : 0),
        currency: payee.currency ?? "IDR",
        direction: payee.direction ?? ("debit" as const),
        ...(payee.incoming ? { incoming: payee.incoming } : {}),
        ...(payee.bankTransfer ? { bankTransfer: payee.bankTransfer } : {}),
        ...(payee.trip ? { trip: payee.trip } : {}),
      };
    });
}).flat();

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
      if ("groups" in saved) {
        const input = readPreferencesInput({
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

export function createDemo(url: () => URL) {
  let raw = $state<string | null>(null);
  const edits = $derived(readEdits(raw));
  const payees = $derived(edits.payees);
  const ends = $derived(edits.ends);
  const preferences = $derived(edits.preferences);
  const month = $derived(shownMonth(url().searchParams.get("month"), currentMonth));
  const categories = $derived(resolveCategories(transactions, payees));
  const data = $derived({
    ...monthOverview(transactions, monthQueryArgs(month, today), categories, ends),
    earliestMonth: shiftMonth(currentMonth, -6),
  });
  const persist = (nextPreferences = preferences) => {
    raw = JSON.stringify({
      groups: samplePayees.map(({ name }) => [payeeKey(name), payees.get(payeeKey(name)) ?? null]),
      ends: [...ends],
      preferences: nextPreferences,
    });
    try {
      sessionStorage.setItem(storageKey, raw);
    } catch {}
  };
  const revisions = new Map<string, { id: string; previous: GroupId | null }>();
  function assign(name: string, group: GroupId | null) {
    if (group === null) payees.delete(name);
    else payees.set(name, group);
    persist();
  }
  const live: Live = {
    get preferences() {
      return preferences;
    },
    setPreferences: async (input) => {
      const next = { ...input, onboarded: true };
      persist(next);
      return next;
    },
    demo: {
      reset: () => {
        revisions.clear();
        raw = null;
        try {
          sessionStorage.removeItem(storageKey);
        } catch {}
      },
    },
    now,
    today,
    get month() {
      return month;
    },
    currentMonth,
    get data() {
      return data;
    },
    get trends() {
      return summarizeTrends(transactions, categories.effective, today, undefined);
    },

    unseen: new Set(),
    markSeen: () => {},
    usePayee: (name, date): PayeeData | null => {
      const rows = transactions.filter(({ counterparty }) => payeeKey(counterparty) === name);
      if (!rows.length) return null;
      const group = payees.get(name) ?? null;
      return {
        ...summarizePayee(rows, group, date),
        name,
        counterparty: rows[0].counterparty,
        suggestedGroup: categories.suggestions.get(name) ?? null,
        automaticGroup: group === null ? categories.effective.get(name) : undefined,
      };
    },
    setPayeeGroup: async (counterparty, group, onlyUnassigned) => {
      const name = payeeKey(counterparty);
      const previous = payees.get(name) ?? null;
      if (previous === group) return null;
      if (onlyUnassigned && previous) throw new Error("Already assigned");
      const id = crypto.randomUUID();
      revisions.set(name, { id, previous });
      assign(name, group);
      return id;
    },
    undoCorrection: async (id) => {
      const match = [...revisions].find(([, value]) => value.id === id);
      if (!match) throw new Error("Correction changed");
      const [name, { previous }] = match;
      revisions.delete(name);
      assign(name, previous);
    },
    endRepeatingPayment: async ({ counterparty, currency, lastPaidAt }: RepeatingPaymentEnd) => {
      ends.set(JSON.stringify([payeeKey(counterparty), currency]), lastPaidAt);
      persist();
    },
  };
  return {
    live,
    mount() {
      try {
        raw = sessionStorage.getItem(storageKey);
      } catch {}
    },
  };
}
