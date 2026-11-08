import { vi } from "vitest";
import type { MonthData } from "../../app/month";
import type { Live } from "../../src/lib/record-types";
import { payeeData } from "./payee";

export function monthData(fields: Partial<MonthData> = {}): MonthData {
  return {
    spentMinor: 60_000_000,
    everydayMinor: 60_000_000,
    bigMinor: 0,
    normalMinor: 40_000_000,
    pace: { everydayMinor: Array(9).fill(60_000_000), normalMinor: Array(31).fill(40_000_000) },
    groups: [{ group: null, amountMinor: 60_000_000, count: 2 }],
    against: [{ group: null, amountMinor: 60_000_000, usualMinor: 40_000_000 }],
    repeating: [],
    suggestions: [{ name: "GRAB", group: "transport" }],
    earliestMonth: "2024-01",
    ungroupedPayees: 1,
    transactions: payeeData()
      .transactions.filter(({ currency }) => currency === "IDR")
      .slice(0, 2),
    ...fields,
  };
}

export function liveData(fields: Partial<Live> = {}): Live {
  return {
    now: Date.parse("2026-10-09T12:00:00+07:00"),
    today: "2026-10-09",
    month: "2026-10",
    currentMonth: "2026-10",
    data: monthData(),
    trends: { today: "2026-10-09", months: [], groups: [] },
    emails: [],
    latestEmailAt: null,
    usePayee: vi.fn(() => payeeData()),
    unseen: new Set(),
    markSeen: vi.fn(),
    setPayeeGroup: vi.fn(async () => {}),
    endRepeatingPayment: vi.fn(async () => {}),
    ...fields,
  };
}
