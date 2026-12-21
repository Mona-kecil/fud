import { parseDateTime } from "./dates";
import { resolveMoney } from "./money";
import type { RawItem, Role } from "./prompt";

export type Party = { text: string; role: Role };

export const normalizeName = (value: string) =>
  value.normalize("NFKC").toLowerCase().replace(/\s+/g, " ").trim();

export function pickCounterparty(
  parties: readonly Party[],
  direction: "in" | "out",
  owners: readonly string[],
): Party | null {
  const own = new Set(owners.map(normalizeName));
  const others = parties.filter((party) => !own.has(normalizeName(party.text)));
  const preferred: Role[] = direction === "out" ? ["merchant", "payee"] : ["payer"];
  for (const role of preferred) {
    const match = others.find((party) => party.role === role);
    if (match) return match;
  }
  return others.find((party) => party.role !== "bank") ?? others[0] ?? null;
}

export function relativeDay(text: string, receivedAt: number): number | null {
  if (/\b(hari ini|tadi|today)\b/i.test(text)) return receivedAt;
  if (/\b(kemarin|yesterday)\b/i.test(text)) return receivedAt - 86_400_000;
  return null;
}

export type Resolved = {
  amountMinor: number;
  currency: string;
  idr: number | null;
  direction: "in" | "out";
  counterparty: string;
  party: Party;
  occurredAt: number;
  dateFromReceipt: boolean;
  reference: string | null;
  bankTransfer: boolean;
};

export function resolveItem(
  raw: RawItem,
  context: { receivedAt: number; owners: readonly string[] },
): Resolved {
  const { money, idr } = resolveMoney(raw);
  const party = pickCounterparty(raw.parties, raw.direction, context.owners);
  if (!party) throw new Error("No counterparty besides the Owner");
  const parsed = raw.dateText ? (relativeDay(raw.dateText, context.receivedAt) ?? parseDateTime(raw.dateText, raw.timeText)) : null;
  if (raw.dateText && parsed === null) throw new Error(`Unreadable date: ${raw.dateText}`);
  return {
    amountMinor: money.amount,
    currency: money.currency,
    idr,
    direction: raw.direction,
    counterparty: party.text,
    party,
    occurredAt: parsed ?? context.receivedAt,
    dateFromReceipt: parsed === null,
    reference: raw.referenceText ?? null,
    bankTransfer: raw.bankTransfer === true,
  };
}
