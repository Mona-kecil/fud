import { generalSubject } from "./gmail";
import { parseReceipt } from "./receipt";
import type { EmailPayload } from "./emailPayload";
import { bcaCashParser, bcaParser } from "./bca";
import { klikbcaParser } from "./klikbca";
import { appleParser } from "./apple";
import { grabParser } from "./grab";

export type ParsedTransaction = {
  amountMinor: number;
  currency: string;
  direction: "debit" | "credit";
  counterparty: string;
  occurredAt: number;
  reference?: string;
  bankTransfer?: true;
  incoming?: true;
};

export type Parser = {
  id: string;
  matchesSender: (sender: string) => boolean;
  parse: (email: Readonly<EmailPayload>) => ParserOutput | null;
};

export type ParsedGrabReceipt = {
  bookingCode: string;
  kind: "ride" | "tip";
  amountMinor: number;
  currency: string;
  from: string;
  to: string;
};

// Existing Transaction Parsers omit the discriminator.
type ParserOutput =
  | (ParsedTransaction & { type?: "transaction" })
  | { type: "grabReceipt"; grabReceipt: ParsedGrabReceipt };

export const registry: Parser[] = [
  bcaParser,
  bcaCashParser,
  klikbcaParser,
  grabParser,
  {
    id: "transaction-receipt",
    matchesSender: (sender) => /^[^<>@\s]+@[^<>@\s]+\.[^<>@\s]+$/.test(sender),
    parse: (email) => (generalSubject(email.subject) ? parseReceipt(email) : null),
  },
  appleParser,
];

export function parseEmail(email: EmailPayload) {
  return parseAttempt(email).result;
}

// Also names the Parser that threw, so the Worker can report a layout break by Parser.
export function parseAttempt(email: EmailPayload) {
  let attempted: string | undefined;
  const result = parseWith(email, (id) => (attempted = id));
  return { result, parserId: attempted };
}

function parseWith(email: EmailPayload, attempt: (id: string) => void) {
  try {
    for (const parser of registry) {
      if (!parser.matchesSender(email.from)) continue;
      attempt(parser.id);
      const output = parser.parse(email);
      if (!output) continue;
      if (output.type === "grabReceipt") {
        const receipt = output.grabReceipt;
        if (
          !receipt ||
          typeof receipt.bookingCode !== "string" ||
          !/^A-[A-Z0-9]+$/.test(receipt.bookingCode) ||
          !["ride", "tip"].includes(receipt.kind) ||
          !Number.isSafeInteger(receipt.amountMinor) ||
          receipt.amountMinor < 0 ||
          receipt.currency !== "IDR" ||
          typeof receipt.from !== "string" ||
          receipt.from.trim() === "" ||
          typeof receipt.to !== "string" ||
          receipt.to.trim() === ""
        ) {
          throw new Error("Parser returned an invalid Grab Receipt");
        }
        return { status: "grabReceipt" as const, grabReceipt: receipt };
      }
      const transaction = { ...output };
      delete transaction.type;
      if (
        !Number.isSafeInteger(transaction.amountMinor) ||
        transaction.amountMinor < 0 ||
        !/^[A-Z]{3}$/.test(transaction.currency) ||
        !Number.isSafeInteger(transaction.occurredAt) ||
        transaction.occurredAt < 0 ||
        transaction.occurredAt > 8.64e15 ||
        !["debit", "credit"].includes(transaction.direction) ||
        (transaction.incoming && transaction.direction !== "credit") ||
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
