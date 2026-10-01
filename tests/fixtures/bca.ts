import { readFileSync } from "node:fs";

export const bcaQrisEmail = {
  gmailMessageId: "fictional-bca-qris",
  from: "BCA <bca@bca.co.id>",
  subject: "Internet Transaction Journal",
  receivedAt: Date.UTC(2025, 8, 3, 1, 10),
  html: readFileSync(new URL("./bca-qris.html", import.meta.url), "utf8"),
};

export const bcaQrisTransaction = {
  amountMinor: 4_275_025,
  currency: "IDR",
  direction: "debit" as const,
  counterparty: "Fable & Fern Cafe",
  occurredAt: Date.UTC(2025, 8, 3, 1, 9, 10),
};

export const bcaVirtualAccountEmail = {
  ...bcaQrisEmail,
  gmailMessageId: "fictional-bca-virtual-account",
  html: readFileSync(new URL("./bca-virtual-account.html", import.meta.url), "utf8"),
};

export const bcaVirtualAccountTransaction = {
  ...bcaQrisTransaction,
  amountMinor: 12_500_000,
  counterparty: "Imaginary Cloud & Co.",
};
