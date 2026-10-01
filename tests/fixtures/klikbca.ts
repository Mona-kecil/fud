import { readFileSync } from "node:fs";

export const klikbcaPurchaseEmail = {
  gmailMessageId: "fictional-klikbca-purchase",
  from: "BCA <PasporBCA@klikbca.com>",
  subject: "Informasi Transaksi Online - Debit BCA [BERHASIL]",
  receivedAt: Date.UTC(2025, 8, 3, 1, 10),
  html: readFileSync(new URL("./klikbca-purchase.html", import.meta.url), "utf8"),
};

export const klikbcaPurchaseTransaction = {
  amountMinor: 4_275_000,
  currency: "IDR",
  direction: "debit" as const,
  counterparty: "Fable & Fern Cafe * ORDER-TEST-47",
  occurredAt: Date.UTC(2025, 8, 3, 1, 9, 10),
};

export const klikbcaRefundEmail = {
  ...klikbcaPurchaseEmail,
  gmailMessageId: "fictional-klikbca-refund",
  subject: "Informasi Pengembalian Dana Transaksi Debit BCA",
  receivedAt: Date.UTC(2025, 8, 4, 1, 13),
  html: readFileSync(new URL("./klikbca-refund.html", import.meta.url), "utf8"),
};

export const klikbcaRefundTransaction = {
  amountMinor: 825_000,
  currency: "IDR",
  direction: "credit" as const,
  counterparty: "Paper Lantern Books",
  occurredAt: Date.UTC(2025, 8, 4, 1, 12, 13),
};

export const klikbcaFailedEmail = {
  ...klikbcaPurchaseEmail,
  gmailMessageId: "fictional-klikbca-failed",
  subject: "Informasi Transaksi Online - Debit BCA [TIDAK BERHASIL]",
  receivedAt: Date.UTC(2025, 8, 5, 1, 16),
  html: readFileSync(new URL("./klikbca-failed.html", import.meta.url), "utf8"),
};
