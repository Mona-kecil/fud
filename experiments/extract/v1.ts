import { parseAttempt } from "../../domain/parsers";
import type { Fixture } from "./fixtures";

export type Expected = {
  status: "parsed" | "grabReceipt" | "unrecognized" | "failed";
  parserId?: string;
  reason?: string;
  items: {
    amountMinor: number;
    currency: string;
    direction: "in" | "out";
    counterparty: string;
    occurredAt: number;
    reference?: string;
    bankTransfer: boolean;
    idr?: number;
  }[];
  grab?: { bookingCode: string; kind: string; amountMinor: number; from: string; to: string };
};

export function expectedFor({ email }: Fixture): Expected {
  const { result, parserId } = parseAttempt(email);
  if (result.status === "parsed") {
    const t = result.transaction;
    return {
      status: "parsed",
      parserId,
      items: [
        {
          amountMinor: t.amountMinor,
          currency: t.currency,
          direction: t.direction === "credit" ? "in" : "out",
          counterparty: t.counterparty,
          occurredAt: t.occurredAt,
          reference: t.reference,
          bankTransfer: t.bankTransfer === true,
        },
      ],
    };
  }
  if (result.status === "grabReceipt") {
    const g = result.grabReceipt;
    return {
      status: "grabReceipt",
      items: [],
      grab: {
        bookingCode: g.bookingCode,
        kind: g.kind,
        amountMinor: g.amountMinor,
        from: g.from,
        to: g.to,
      },
    };
  }
  return {
    status: result.status,
    reason: result.status === "failed" ? result.reason : undefined,
    items: [],
  };
}
