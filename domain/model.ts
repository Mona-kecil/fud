import type { EmailPayload } from "./emailPayload";
import type { ParsedGrabReceipt, ParsedTransaction } from "./parsers";

export type Transaction = ParsedTransaction & {
  _id: string;
  _creationTime: number;
  emailId: string;
  parserId: string;
};

export type ParseStatus =
  | { status: "parsed"; transactionId: string }
  | { status: "grabReceipt"; grabReceiptId: string }
  | { status: "unrecognized" }
  | { status: "failed"; reason: string };

export type InboundEmail = Omit<EmailPayload, "text" | "html"> & {
  _id: string;
  _creationTime: number;
  parse: ParseStatus;
};

export type GrabReceipt = ParsedGrabReceipt & { _id: string; emailId: string };
