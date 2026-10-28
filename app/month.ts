import type { GroupId } from "../domain/groups";
import type { GrabTrip } from "../domain/grab";
import { merchantName, payeeKey } from "../domain/payee";
import {
  daysInMonth,
  isMonth,
  jakartaDate,
  netMinor,
  shiftMonth,
  spentMinor,
  summarizeMonth,
  type RepeatingPayment,
  type summarizeTrends,
} from "../domain/spendingRules";

export { payeeKey, jakartaDate, shiftMonth, daysInMonth };
export type { GroupId };

const uppercaseNameWords = [
  "PT",
  "CV",
  "TBK",
  "UD",
  "QRIS",
  "BCA",
  "BNI",
  "BRI",
  "BSI",
  "ATM",
  "KFC",
  "RS",
  "RSIA",
  "RSPI",
  "SPBU",
  "PLN",
  "BPJS",
  "DKI",
  "UNIV",
  "IDM",
];

export function displayName(counterparty: string) {
  const name = merchantName(counterparty);
  if (/\p{Ll}/u.test(name)) return name;
  return name.replace(/[^\s\/&.()'-]+/g, (word, offset: number) => {
    if (/\d/.test(word)) return word;
    if (offset > 0 && ".'".includes(name[offset - 1])) return word.toLowerCase();
    if (!/[AEIOU]/.test(word) || uppercaseNameWords.includes(word)) return word;
    return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
  });
}

export type MonthTransaction = {
  _id: string;
  _creationTime: number;
  counterparty: string;
  occurredAt: number;
  amountMinor: number;
  currency: string;
  direction: "debit" | "credit";
  group: GroupId | null;
  big: boolean;
  trip?: GrabTrip;
};

export function transactionName(transaction: MonthTransaction): string {
  if (!transaction.trip) return displayName(transaction.counterparty) || "Tanpa nama";
  const { kind, from, to } = transaction.trip;
  return `${kind === "tip" ? "Tip · " : ""}${from} → ${to}`;
}
export type MonthData = {
  spentMinor: number;
  everydayMinor: number;
  bigMinor: number;
  normalMinor: number | null;
  pace: { everydayMinor: number[]; normalMinor: number[] | null };
  repeating: RepeatingPayment[];
  groups: { group: GroupId | null; amountMinor: number; count: number }[];
  transactions: MonthTransaction[];
  ungroupedPayees: number;
  earliestMonth: string | null;
  suggestions: GroupSuggestion[];
  against: Against[];
};
export type Against = { group: GroupId | null; amountMinor: number; usualMinor: number | null };
export type GroupSuggestion = { name: string; group: GroupId };
export type TrendsData = ReturnType<typeof summarizeTrends>;

export function projectMonth(
  data: MonthData,
  changes: ReadonlyMap<string, GroupId | null>,
  month: string,
  today: string,
  bigThresholdMinor: number,
): MonthData {
  const payees = new Map<string, GroupId>();
  for (const transaction of data.transactions) {
    if (transaction.group !== null)
      payees.set(payeeKey(transaction.counterparty), transaction.group);
  }
  for (const [name, group] of changes) {
    if (group === null) payees.delete(name);
    else payees.set(name, group);
  }
  const summary = summarizeMonth(
    data.transactions,
    payees,
    month,
    month === today.slice(0, 7) ? Number(today.slice(8, 10)) : undefined,
    bigThresholdMinor,
  );
  const byId = new Map(summary.transactions.map((transaction) => [transaction._id, transaction]));
  return {
    ...data,
    ...summary,
    transactions: data.transactions.map((transaction) => byId.get(transaction._id) ?? transaction),
    suggestions: data.suggestions.filter(({ name }) => !changes.has(name)),
    // This snapshot has no historical Payee contributions. Comparisons wait for refresh.
    against: summary.groups
      .filter(({ group }) => group !== "own")
      .map(({ group, amountMinor }) => ({ group, amountMinor, usualMinor: null })),
  };
}

export function payeeHref(name: string, month: string) {
  return `/payee?name=${encodeURIComponent(name)}&month=${month}`;
}

export const monthLabel = (month: string, year = true) =>
  new Intl.DateTimeFormat("id-ID", {
    month: "long",
    ...(year ? { year: "numeric" } : {}),
    timeZone: "Asia/Jakarta",
  }).format(new Date(`${month}-01T00:00:00+07:00`));
export type RepeatingPaymentEnd = Pick<
  RepeatingPayment,
  "counterparty" | "currency" | "lastPaidAt"
>;

export function dayLabel(date: string, weekday = true) {
  const parts = new Intl.DateTimeFormat("id-ID", {
    ...(weekday ? { weekday: "short" } : {}),
    day: "numeric",
    month: "short",
    timeZone: "Asia/Jakarta",
  }).formatToParts(new Date(`${date}T00:00:00+07:00`));
  const part = (type: Intl.DateTimeFormatPartTypes) =>
    parts.find((part) => part.type === type)?.value;
  return `${weekday ? `${part("weekday")}, ` : ""}${part("day")} ${part("month")}`;
}

export function shownMonth(value: string | null, currentMonth: string) {
  return value !== null && isMonth(value) && value <= currentMonth ? value : currentMonth;
}

export function monthQueryArgs(month: string, today: string) {
  return month === today.slice(0, 7)
    ? { month, throughDay: Number(today.slice(8, 10)) }
    : { month };
}

export function daysFor(transactions: MonthTransaction[], filter?: GroupId | null) {
  const days = new Map<
    string,
    { date: string; amountMinor: number; transactions: MonthTransaction[] }
  >();
  for (const transaction of transactions) {
    if (filter !== undefined && transaction.group !== filter) continue;
    const date = jakartaDate(transaction.occurredAt);
    const day = days.get(date) ?? { date, amountMinor: 0, transactions: [] };
    day.amountMinor += spentMinor(transaction);
    day.transactions.push(transaction);
    days.set(date, day);
  }
  return [...days.values()];
}

export type Payee = {
  name: string;
  counterparty: string;
  amountMinor: number;
  otherAmounts: { currency: string; amountMinor: number }[];
  group: GroupId | null;
};

export function payeesFor(transactions: MonthTransaction[]) {
  const payees = new Map<string, Payee>();
  for (const transaction of transactions) {
    const name = payeeKey(transaction.counterparty);
    const payee = payees.get(name) ?? {
      name,
      counterparty: transaction.counterparty,
      amountMinor: 0,
      otherAmounts: [],
      group: transaction.group,
    };
    payee.amountMinor += netMinor(transaction);
    if (transaction.currency !== "IDR") {
      let amount = payee.otherAmounts.find(({ currency }) => currency === transaction.currency);
      if (amount === undefined) {
        amount = { currency: transaction.currency, amountMinor: 0 };
        payee.otherAmounts.push(amount);
      }
      amount.amountMinor +=
        transaction.direction === "debit" ? transaction.amountMinor : -transaction.amountMinor;
    }
    payees.set(name, payee);
  }
  return [...payees.values()].sort(
    (a, b) => b.amountMinor - a.amountMinor || a.name.localeCompare(b.name),
  );
}

export type GroupSave = {
  name: string;
  counterparty: string;
  group: GroupId | null;
  request: number;
};
export type SheetState = {
  open: boolean;
  hadFailure: boolean;
  payees: Payee[];
  index: number;
  remove: boolean;
  pending: GroupSave[];
  errors: GroupSave[];
  latest: Record<string, number>;
  requests: number[];
};
export type SheetAction =
  | { type: "open"; payees: Payee[]; remove: boolean }
  | { type: "close" }
  | { type: "save"; save: GroupSave; advance: boolean }
  | { type: "settled"; request: number; failed: boolean };

export const emptySheet: SheetState = {
  open: false,
  hadFailure: false,
  payees: [],
  index: 0,
  remove: false,
  pending: [],
  errors: [],
  latest: {},
  requests: [],
};

export function sheetReducer(state: SheetState, action: SheetAction): SheetState {
  if (action.type === "open")
    return {
      ...state,
      open: true,
      hadFailure: false,
      payees: action.payees,
      index: 0,
      remove: action.remove,
      requests: [],
    };
  if (action.type === "close") return { ...state, open: false };
  if (action.type === "save")
    return {
      ...state,
      open:
        state.open && !(action.advance && (state.remove || state.index + 1 >= state.payees.length)),
      index: state.index + (action.advance && !state.remove ? 1 : 0),
      pending: [...state.pending, action.save],
      errors: state.errors.filter(({ name }) => name !== action.save.name),
      latest: { ...state.latest, [action.save.name]: action.save.request },
      requests: state.open ? [...state.requests, action.save.request] : state.requests,
    };
  const save = state.pending.find(({ request }) => request === action.request);
  const superseded = save && state.latest[save.name] > save.request;
  const pending = state.pending.filter(({ request }) => request !== action.request);
  const errors = action.failed && save && !superseded ? [...state.errors, save] : state.errors;
  return {
    ...state,
    hadFailure:
      state.hadFailure ||
      Boolean(action.failed && save && !superseded && state.requests.includes(action.request)),
    pending,
    errors,
  };
}
