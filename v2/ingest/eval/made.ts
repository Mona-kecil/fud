// Made-up mail for what V1's fixtures do not show: long numbers to copy as tags, and a tax line
// beside the sum paid. None of it is in V1's split.
import type { ExpectedItem, Fixture } from "./fixtures.ts";

const page = (greeting: string, rows: ReadonlyArray<readonly [string, string]>) =>
  `<html><body><p>${greeting}</p><table>${rows
    .map(([label, value]) => `<tr><td>${label}</td><td>:</td><td>${value}</td></tr>`)
    .join("")}</table></body></html>`;

const made = (
  name: string,
  from: string,
  subject: string,
  body: string,
  expected: Omit<ExpectedItem, "direction" | "currency" | "exact">,
  currency = "IDR",
): Fixture & { expected: ExpectedItem[] } => ({
  name,
  group: "made",
  email: {
    gmailMessageId: name,
    from,
    subject,
    receivedAt: Date.UTC(2025, 11, 1),
    ...(body.startsWith("<") ? { html: body } : { text: body }),
  },
  expected: [{ ...expected, direction: "out", currency, exact: true }],
});

export const madeFixtures = [
  made(
    "tags-transfer",
    "Bank Rekaan <notifikasi@bank.example>",
    "Transfer Journal",
    page("Hello NARA CONTOH, here are the details of your transfer.", [
      ["Status", "Successful"],
      ["Transaction Date", "17 Nov 2025 10:42:07"],
      ["Source of Fund", "8830012345"],
      ["Beneficiary Account", "1320019876543"],
      ["Beneficiary Name", "RIVA CONTOH"],
      ["Amount", "IDR 150,000.00"],
      ["Reference No.", "20251117104207123456"],
    ]),
    {
      amountMinor: 15_000_000,
      counterparty: "RIVA CONTOH",
      occurredAt: Date.parse("2025-11-17T10:42:07+07:00"),
      reference: "20251117104207123456",
      account: "••••2345",
    },
  ),
  made(
    "tags-bill",
    "Bank Rekaan <notifikasi@bank.example>",
    "Pembayaran PLN berhasil",
    page("Halo NARA CONTOH, pembayaran tagihan listrik Anda berhasil.", [
      ["Tanggal Transaksi", "2025-11-05 19:03:11"],
      ["Penyedia Jasa", "PLN Pascabayar"],
      ["IDPEL", "512345678901"],
      ["Dari Rekening", "1234567890"],
      ["Jumlah Tagihan", "Rp 210.000"],
      ["Biaya Admin", "Rp 2.500"],
      ["Total Bayar", "Rp 212.500"],
      ["No. Referensi", "0000123456789012345"],
    ]),
    {
      amountMinor: 21_250_000,
      counterparty: "PLN Pascabayar",
      occurredAt: Date.parse("2025-11-05T19:03:11+07:00"),
      reference: "0000123456789012345",
      account: "••••7890",
    },
  ),
  made(
    "tags-wallet",
    "Dompet Rekaan <halo@wallet.example>",
    "Pembayaran berhasil",
    page("Hai NARA CONTOH, pembayaranmu sudah kami terima.", [
      ["Toko", "Kedai Kopi Angan"],
      ["Tanggal", "02/11/2025"],
      ["Jam", "08.15 WIB"],
      ["Nomor Kartu", "5210 9900 8877 6612"],
      ["Total Bayar", "Rp 75.000"],
      ["ID Transaksi", "9021-4477-0018-2653-7710"],
    ]),
    {
      amountMinor: 7_500_000,
      counterparty: "Kedai Kopi Angan",
      occurredAt: Date.parse("2025-11-02T08:15:00+07:00"),
      reference: "9021-4477-0018-2653-7710",
      account: "••••6612",
    },
  ),
  made(
    "made-tax-table",
    "Toko Rekaan <tagihan@store.example>",
    "Your order from Paper Moon Store",
    page("Thanks, NARA CONTOH. This is your invoice.", [
      ["Seller", "Paper Moon Store"],
      ["Order number", "55002019283746"],
      ["Ordered on", "8 November 2025 21:14"],
      ["Items", "USD 20.00"],
      ["VAT", "USD 2.20"],
      ["Charged to card", "USD 22.20"],
      ["Card", "4111 2222 3333 8888"],
    ]),
    {
      amountMinor: 2_220,
      counterparty: "Paper Moon Store",
      occurredAt: Date.parse("2025-11-08T21:14:00+07:00"),
      reference: "55002019283746",
      account: "••••8888",
    },
    "USD",
  ),
  made(
    "made-tax-plain",
    "billing@teapot.example",
    "Your receipt from Cloud Teapot",
    "Plan: EUR 40.00\nVAT: EUR 4.40\nYou paid: EUR 44.40\nPaid on: 2025-11-09T07:12:00Z\nInvoice: CT-55002019283746",
    {
      amountMinor: 4_440,
      counterparty: "Cloud Teapot",
      occurredAt: Date.parse("2025-11-09T07:12:00Z"),
      reference: "CT-55002019283746",
    },
    "EUR",
  ),
  made(
    "tags-afternoon",
    "Kartu Rekaan <alert@card.example>",
    "Card transaction alert",
    page("Dear NARA CONTOH, your card was used for this purchase.", [
      ["Merchant", "Warung Fiktif Sejahtera"],
      ["Date", "14 November 2025"],
      ["Time", "4:27 PM"],
      ["Card Number", "4111 2222 3333 4444"],
      ["Amount", "IDR 48,500.00"],
      ["Trace Number", "881200455677310092"],
    ]),
    {
      amountMinor: 4_850_000,
      counterparty: "Warung Fiktif Sejahtera",
      occurredAt: Date.parse("2025-11-14T16:27:00+07:00"),
      reference: "881200455677310092",
      account: "••••4444",
    },
  ),
];
