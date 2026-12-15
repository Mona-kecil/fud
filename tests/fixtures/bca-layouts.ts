import { readFileSync } from "node:fs";
import type { EmailPayload } from "../../domain/emailPayload";
import type { ParsedTransaction } from "../../domain/parsers";

function fixture(name: string, subject: string, month: number): EmailPayload {
  return {
    gmailMessageId: `fictional-${name}`,
    from: "BCA <bca@bca.co.id>",
    subject,
    receivedAt: Date.UTC(2025, month, 3, 1, 10),
    html: readFileSync(new URL(`./${name}.html`, import.meta.url), "utf8"),
  };
}

export const bcaLayouts: {
  name: string;
  email: EmailPayload;
  transaction: ParsedTransaction | null;
}[] = [
  {
    name: "bca-en-qris-1",
    email: fixture("bca-en-qris-1", "Internet Transaction Journal", 8),
    transaction: {
      amountMinor: 3300000,
      currency: "IDR",
      direction: "debit",
      counterparty: "Fable & Fern Cafe",
      occurredAt: Date.UTC(2025, 8, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-en-virtual-account-1",
    email: fixture("bca-en-virtual-account-1", "Internet Transaction Journal", 8),
    transaction: {
      amountMinor: 12500000,
      currency: "IDR",
      direction: "debit",
      counterparty: "Imaginary Cloud & Co. / Fiction Service",
      occurredAt: Date.UTC(2025, 8, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-en-currency-transfer-1",
    email: fixture("bca-en-currency-transfer-1", "Internet Transaction Journal", 8),
    transaction: {
      bankTransfer: true,
      amountMinor: 3300000,
      currency: "IDR",
      direction: "debit",
      counterparty: "JAMIE SAMPLE",
      occurredAt: Date.UTC(2025, 8, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-en-beneficiary-removal-1",
    email: fixture("bca-en-beneficiary-removal-1", "Internet Transaction Journal", 8),
    transaction: null,
  },
  {
    name: "bca-en-bank-transfer-1",
    email: fixture("bca-en-bank-transfer-1", "Internet Transaction Journal", 8),
    transaction: {
      bankTransfer: true,
      amountMinor: 3550000,
      currency: "IDR",
      direction: "debit",
      counterparty: "JAMIE SAMPLE",
      occurredAt: Date.UTC(2025, 8, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-en-currency-transfer-2",
    email: fixture("bca-en-currency-transfer-2", "Internet Transaction Journal", 8),
    transaction: {
      bankTransfer: true,
      amountMinor: 3300000,
      currency: "IDR",
      direction: "debit",
      counterparty: "JAMIE SAMPLE",
      occurredAt: Date.UTC(2025, 8, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-en-virtual-account-2",
    email: fixture("bca-en-virtual-account-2", "Internet Transaction Journal", 8),
    transaction: {
      amountMinor: 12500000,
      currency: "IDR",
      direction: "debit",
      counterparty: "Imaginary Cloud & Co. / Fiction Service",
      occurredAt: Date.UTC(2025, 8, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-en-virtual-account-3",
    email: fixture("bca-en-virtual-account-3", "Internet Transaction Journal", 8),
    transaction: {
      amountMinor: 12500000,
      currency: "IDR",
      direction: "debit",
      counterparty: "Imaginary Cloud & Co. / Fiction Service",
      occurredAt: Date.UTC(2025, 8, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-en-virtual-account-4",
    email: fixture("bca-en-virtual-account-4", "Internet Transaction Journal", 8),
    transaction: {
      amountMinor: 12500000,
      currency: "IDR",
      direction: "debit",
      counterparty: "Imaginary Cloud & Co. / Fiction Service",
      occurredAt: Date.UTC(2025, 8, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-en-beneficiary-removal-2",
    email: fixture("bca-en-beneficiary-removal-2", "Internet Transaction Journal", 8),
    transaction: null,
  },
  {
    name: "bca-en-bank-transfer-2",
    email: fixture("bca-en-bank-transfer-2", "Internet Transaction Journal", 8),
    transaction: {
      bankTransfer: true,
      amountMinor: 3550000,
      currency: "IDR",
      direction: "debit",
      counterparty: "JAMIE SAMPLE",
      occurredAt: Date.UTC(2025, 8, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-en-virtual-account-5",
    email: fixture("bca-en-virtual-account-5", "Internet Transaction Journal", 8),
    transaction: {
      amountMinor: 12750000,
      currency: "IDR",
      direction: "debit",
      counterparty: "Imaginary Cloud & Co. / Fiction Service",
      occurredAt: Date.UTC(2025, 8, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-en-pocket-1",
    email: fixture("bca-en-pocket-1", "Internet Transaction Journal", 8),
    transaction: null,
  },
  {
    name: "bca-en-virtual-account-6",
    email: fixture("bca-en-virtual-account-6", "Internet Transaction Journal", 8),
    transaction: {
      amountMinor: 12750000,
      currency: "IDR",
      direction: "debit",
      counterparty: "Imaginary Cloud & Co. / Fiction Service",
      occurredAt: Date.UTC(2025, 8, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-en-flazz-1",
    email: fixture("bca-en-flazz-1", "Internet Transaction Journal", 8),
    transaction: {
      amountMinor: 3300000,
      currency: "IDR",
      direction: "debit",
      counterparty: "Flazz",
      occurredAt: Date.UTC(2025, 8, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-en-currency-transfer-3",
    email: fixture("bca-en-currency-transfer-3", "Internet Transaction Journal", 8),
    transaction: {
      bankTransfer: true,
      amountMinor: 3300000,
      currency: "IDR",
      direction: "debit",
      counterparty: "JAMIE SAMPLE",
      occurredAt: Date.UTC(2025, 8, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-en-currency-transfer-4",
    email: fixture("bca-en-currency-transfer-4", "Internet Transaction Journal", 8),
    transaction: {
      bankTransfer: true,
      amountMinor: 3300000,
      currency: "IDR",
      direction: "debit",
      counterparty: "JAMIE SAMPLE",
      occurredAt: Date.UTC(2025, 8, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-en-qris-transfer-1",
    email: fixture("bca-en-qris-transfer-1", "Internet Transaction Journal", 8),
    transaction: {
      bankTransfer: true,
      amountMinor: 3550000,
      currency: "IDR",
      direction: "debit",
      counterparty: "JAMIE SAMPLE",
      occurredAt: Date.UTC(2025, 8, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-en-qris-transfer-2",
    email: fixture("bca-en-qris-transfer-2", "Internet Transaction Journal", 8),
    transaction: {
      bankTransfer: true,
      amountMinor: 3300000,
      currency: "IDR",
      direction: "debit",
      counterparty: "JAMIE SAMPLE",
      occurredAt: Date.UTC(2025, 8, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-en-qris-2",
    email: fixture("bca-en-qris-2", "Internet Transaction Journal", 8),
    transaction: {
      amountMinor: 3300000,
      currency: "IDR",
      direction: "debit",
      counterparty: "Fable & Fern Cafe",
      occurredAt: Date.UTC(2025, 8, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-en-qris-foreign-1",
    email: fixture("bca-en-qris-foreign-1", "Internet Transaction Journal", 8),
    transaction: {
      amountMinor: 33000000,
      currency: "IDR",
      direction: "debit",
      counterparty: "Fable & Fern Cafe",
      occurredAt: Date.UTC(2025, 8, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-en-bank-transfer-3",
    email: fixture("bca-en-bank-transfer-3", "Internet Transaction Journal", 8),
    transaction: {
      bankTransfer: true,
      amountMinor: 3550000,
      currency: "IDR",
      direction: "debit",
      counterparty: "JAMIE SAMPLE",
      occurredAt: Date.UTC(2025, 8, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-en-cash-withdrawal-1",
    email: fixture("bca-en-cash-withdrawal-1", "Cash Withdrawal Successful", 8),
    transaction: {
      amountMinor: 3300000,
      currency: "IDR",
      direction: "debit",
      counterparty: "Cash withdrawal",
      occurredAt: Date.UTC(2025, 8, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-en-cash-deposit-1",
    email: fixture("bca-en-cash-deposit-1", "Cash Deposit Successful", 8),
    transaction: {
      amountMinor: 3300000,
      currency: "IDR",
      direction: "credit",
      incoming: true,
      counterparty: "ALEX EXAMPLE",
      occurredAt: Date.UTC(2025, 8, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-id-virtual-account-1",
    email: fixture("bca-id-virtual-account-1", "Internet Transaction Journal", 4),
    transaction: {
      amountMinor: 12750000,
      currency: "IDR",
      direction: "debit",
      counterparty: "Imaginary Cloud & Co. / Fiction Service",
      occurredAt: Date.UTC(2025, 4, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-id-qris-1",
    email: fixture("bca-id-qris-1", "Internet Transaction Journal", 4),
    transaction: {
      amountMinor: 3300000,
      currency: "IDR",
      direction: "debit",
      counterparty: "Fable & Fern Cafe",
      occurredAt: Date.UTC(2025, 4, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-id-virtual-account-2",
    email: fixture("bca-id-virtual-account-2", "Internet Transaction Journal", 4),
    transaction: {
      amountMinor: 12500000,
      currency: "IDR",
      direction: "debit",
      counterparty: "Imaginary Cloud & Co. / Fiction Service",
      occurredAt: Date.UTC(2025, 4, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-id-virtual-account-3",
    email: fixture("bca-id-virtual-account-3", "Internet Transaction Journal", 4),
    transaction: {
      amountMinor: 12500000,
      currency: "IDR",
      direction: "debit",
      counterparty: "Imaginary Cloud & Co. / Fiction Service",
      occurredAt: Date.UTC(2025, 4, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-id-bank-transfer-1",
    email: fixture("bca-id-bank-transfer-1", "Internet Transaction Journal", 4),
    transaction: {
      bankTransfer: true,
      amountMinor: 3300000,
      currency: "IDR",
      direction: "debit",
      counterparty: "JAMIE SAMPLE",
      occurredAt: Date.UTC(2025, 4, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-id-currency-transfer-1",
    email: fixture("bca-id-currency-transfer-1", "Internet Transaction Journal", 4),
    transaction: {
      bankTransfer: true,
      amountMinor: 3300000,
      currency: "IDR",
      direction: "debit",
      counterparty: "JAMIE SAMPLE",
      occurredAt: Date.UTC(2025, 4, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-id-currency-transfer-2",
    email: fixture("bca-id-currency-transfer-2", "Internet Transaction Journal", 4),
    transaction: {
      bankTransfer: true,
      amountMinor: 3300000,
      currency: "IDR",
      direction: "debit",
      counterparty: "JAMIE SAMPLE",
      occurredAt: Date.UTC(2025, 4, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-id-virtual-account-4",
    email: fixture("bca-id-virtual-account-4", "Internet Transaction Journal", 4),
    transaction: {
      amountMinor: 12750000,
      currency: "IDR",
      direction: "debit",
      counterparty: "Imaginary Cloud & Co. / Fiction Service",
      occurredAt: Date.UTC(2025, 4, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-id-bank-transfer-2",
    email: fixture("bca-id-bank-transfer-2", "Internet Transaction Journal", 4),
    transaction: {
      bankTransfer: true,
      amountMinor: 3550000,
      currency: "IDR",
      direction: "debit",
      counterparty: "JAMIE SAMPLE",
      occurredAt: Date.UTC(2025, 4, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-id-cash-withdrawal-1",
    email: fixture("bca-id-cash-withdrawal-1", "Tarik Tunai Berhasil", 4),
    transaction: {
      amountMinor: 3300000,
      currency: "IDR",
      direction: "debit",
      counterparty: "Cash withdrawal",
      occurredAt: Date.UTC(2025, 4, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-id-flazz-1",
    email: fixture("bca-id-flazz-1", "Internet Transaction Journal", 4),
    transaction: {
      amountMinor: 3300000,
      currency: "IDR",
      direction: "debit",
      counterparty: "Flazz",
      occurredAt: Date.UTC(2025, 4, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-id-bank-transfer-3",
    email: fixture("bca-id-bank-transfer-3", "Internet Transaction Journal", 4),
    transaction: {
      bankTransfer: true,
      amountMinor: 3550000,
      currency: "IDR",
      direction: "debit",
      counterparty: "JAMIE SAMPLE",
      occurredAt: Date.UTC(2025, 4, 3, 1, 9, 10),
    },
  },
  {
    name: "bca-id-cash-deposit-1",
    email: fixture("bca-id-cash-deposit-1", "Setor Tunai Berhasil", 4),
    transaction: {
      amountMinor: 3300000,
      currency: "IDR",
      direction: "credit",
      incoming: true,
      counterparty: "ALEX EXAMPLE",
      occurredAt: Date.UTC(2025, 4, 3, 1, 9, 10),
    },
  },
];
