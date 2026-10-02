import type { EmailPayload } from "./emailPayload";
import { bcaCashParser, bcaParser } from "./bca";
import { klikbcaParser } from "./klikbca";
import { appleParser } from "./apple";

export type ParsedTransaction = {
  amountMinor: number;
  currency: string;
  direction: "debit" | "credit";
  counterparty: string;
  occurredAt: number;
  reference?: string;
};

export type Parser = {
  id: string;
  matchesSender: (sender: string) => boolean;
  parse: (email: Readonly<EmailPayload>) => ParsedTransaction | null;
};

export const registry: Parser[] = [bcaParser, bcaCashParser, klikbcaParser, appleParser];

export function parseEmail(email: EmailPayload) {
  try {
    for (const parser of registry) {
      if (!parser.matchesSender(email.from)) continue;
      const transaction = parser.parse(email);
      if (!transaction) continue;
      if (
        !Number.isSafeInteger(transaction.amountMinor) ||
        transaction.amountMinor < 0 ||
        !/^[A-Z]{3}$/.test(transaction.currency) ||
        !Number.isSafeInteger(transaction.occurredAt) ||
        transaction.occurredAt < 0 ||
        transaction.occurredAt > 8.64e15 ||
        !["debit", "credit"].includes(transaction.direction) ||
        typeof transaction.counterparty !== "string" ||
        (transaction.reference !== undefined &&
          (typeof transaction.reference !== "string" || transaction.reference.trim() === ""))
      ) {
        throw new Error("Parser returned an invalid Transaction");
      }
      return { status: "parsed" as const, transaction, parserId: parser.id };
    }
    return { status: "unrecognized" as const };
  } catch (error) {
    return {
      status: "failed" as const,
      reason: error instanceof Error ? error.message : String(error),
    };
  }
}
