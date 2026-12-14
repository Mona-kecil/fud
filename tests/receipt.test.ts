import { expect, test } from "vitest";
import { parseEmail } from "../domain/parsers";
import { slimHtml } from "../domain/emailBody";
import { walletReceipt, onlineReceipt, incomingReceipt } from "./fixtures/receipt";

test("a new wallet in Bahasa Indonesia uses the final total and Jakarta transaction time", () => {
  for (const html of [walletReceipt.html, slimHtml(walletReceipt.html)]) {
    expect(parseEmail({ ...walletReceipt, html })).toEqual({
      status: "parsed",
      parserId: "transaction-receipt",
      transaction: {
        counterparty: "Toko Awan & Bulan",
        amountMinor: 4950000,
        currency: "IDR",
        direction: "debit",
        occurredAt: Date.parse("2026-10-18T05:06:55Z"),
        reference: "receipt:receipts@dompet.example:payment:FIKTIF-0123",
      },
    });
  }
});
test("a store receipt can name the merchant in the subject and include a timezone", () => {
  expect(parseEmail(onlineReceipt)).toMatchObject({
    status: "parsed",
    transaction: {
      counterparty: "Lantern Studio",
      currency: "USD",
      amountMinor: 1325,
      occurredAt: Date.parse("2026-10-18T05:01:00Z"),
    },
  });
});
test("incoming transfers are distinct from refunds and fall back to Gmail receipt time", () => {
  expect(parseEmail(incomingReceipt)).toMatchObject({
    status: "parsed",
    transaction: {
      counterparty: "Jamie Sample",
      incoming: true,
      direction: "credit",
      currency: "IDR",
      amountMinor: 125000000,
      occurredAt: incomingReceipt.receivedAt,
    },
  });
});
test.each([
  ["Transfer masuk", "Jamie Sample", "credit"],
  ["Transfer keluar berhasil", "Terry Sample", "debit"],
] as const)(
  "uses the direction of %s when both names are on the receipt",
  (subject, counterparty, direction) => {
    expect(
      parseEmail({
        ...onlineReceipt,
        subject,
        text: "Nama Pengirim: Jamie Sample\nNama Penerima: Terry Sample\nNominal: Rp80.000",
      }),
    ).toMatchObject({ transaction: { direction, counterparty, amountMinor: 8000000 } });
  },
);
test.each([
  "Anda telah menerima transfer sebesar Rp80.000 dari Jamie Sample.",
  "Transfer sebesar Rp80.000 dari Jamie Sample berhasil.",
  "You received IDR 80,000 from Jamie Sample.",
])("recognizes incoming wording in %s without relying on the subject for direction", (text) => {
  expect(parseEmail({ ...onlineReceipt, subject: "Transaction notification", text })).toMatchObject(
    {
      transaction: {
        direction: "credit",
        incoming: true,
        counterparty: "Jamie Sample",
        amountMinor: 8000000,
      },
    },
  );
});
test("both parties without a direction are ambiguous", () => {
  expect(
    parseEmail({
      ...onlineReceipt,
      subject: "Transfer berhasil",
      text: "Pengirim: Awan\nPenerima: Bulan\nJumlah: Rp80.000",
    }),
  ).toEqual({ status: "unrecognized" });
});
test.each([
  [
    "Refund completed",
    "Merchant: Shop Sample\nAmount refunded: Rp 12.345,67",
    "Shop Sample",
    1234567,
    "credit",
  ],
  [
    "Pengembalian dana berhasil",
    "Toko: Rumah Awan\nNominal: IDR 45,000",
    "Rumah Awan",
    4500000,
    "credit",
  ],
  ["Payment confirmation", "You paid USD 23.50 to Lantern Books.", "Lantern Books", 2350, "debit"],
  [
    "Transaksi berhasil",
    "Pembayaran sebesar Rp72.000 di Warung Angin berhasil.",
    "Warung Angin",
    7200000,
    "debit",
  ],
  [
    "Bukti transfer",
    "Nama Penerima: Terry Sample\nTotal transfer: Rp1.000.000",
    "Terry Sample",
    100000000,
    "debit",
  ],
  [
    "Invoice 4123",
    "Status: Paid\nSeller: Studio Example\nGrand Total: EUR 1.234,50",
    "Studio Example",
    123450,
    "debit",
  ],
  ["Struk belanja", "Toko: Toko Sample\nTotal Rp75.000", "Toko Sample", 7500000, "debit"],
  ["Payment successful", "Merchant: Short Test\nTotal: 149.50 USD", "Short Test", 14950, "debit"],
  ["You sent money", "You sent SGD 12.30 to Alex Example", "Alex Example", 1230, "debit"],
  ["Payment received", "Sender: Tiny Studio\nAmount: USD 123.45", "Tiny Studio", 12345, "credit"],
] as const)("recognizes %s", (subject, text, counterparty, amountMinor, direction) => {
  const result = parseEmail({ ...onlineReceipt, subject, text });
  expect(result).toMatchObject({
    status: "parsed",
    transaction: { counterparty, amountMinor, direction },
  });
  if (subject === "Bukti transfer")
    expect(result).toMatchObject({ transaction: { bankTransfer: true } });
});
test.each([
  ["Invoice", "Total: Rp 10.000"],
  ["Payment due tomorrow", "Amount paid: Rp 10.000"],
  ["Pembayaran gagal", "Status: Berhasil\nTotal: Rp 10.000"],
  ["Receipt", "Status: Pending\nTotal: Rp 10.000"],
  ["Receipt", "Total: Rp 10.000\nTotal: Rp 20.000"],
  ["Receipt", "Total: Rp 10.000\nMerchant: Second Merchant"],
  ["Receipt", "Total: Rp 10.000\nDate: 31/02/2026"],
  ["Receipt", "Total: Rp 10.000\nDate: 01/01/2099"],
  ["Receipt", "Total: Rp 12.34.56"],
  ["Receipt", "Total: Rp 0"],
  ["Receipt", "Total: Rp 9999999999999999999999999"],
  ["Receipt", "Total: $123.40"],
  ["Receipt", "Balance: IDR 900000\nDiscount: IDR 2000"],
  ["Re: Your receipt", "Total: Rp 10.000"],
  ["Promo pembayaran sukses", "Total: Rp 10.000"],
  ["OTP transaksi berhasil", "Total: Rp 10.000"],
  ["Receipt", "Total: Rp 10.000\nNote: valid\nTitle: transaction\nStatus\nFailed"],
  ["Transaction receipt", "You paid USD 1.00 to Orbit\nAmount paid: USD 1.00"],
  ["Payment not successful", "Total: Rp 10.000"],
  ["Payment receipt", "Amount paid: Rp 10.000\nAmount paid: Rp 20.000"],
  ["Payment receipt", "Status: Cancelled\nAmount paid: Rp 10.000"],
  ["Payment receipt", "You paid USD 25 to Tiny Store\nYou received USD 4 from Tiny Store"],
])("does not invent a charge for %s (%s)", (subject, body) => {
  expect(
    parseEmail({ ...onlineReceipt, subject, text: "Merchant: Example Shop\n" + body }),
  ).toEqual({ status: "unrecognized" });
});
test("a contradictory MIME alternative cannot supply an amount", () => {
  expect(parseEmail({ ...onlineReceipt, html: "<p>Amount paid: USD 999.00</p>" })).toEqual({
    status: "unrecognized",
  });
});

test.each([
  ["Date: October 18, 2026\nTime: 11:30 WIB", "2026-10-18T04:30:00Z"],
  ["Tanggal: 18/10/2026\nJam: 11.30.00 WITA", "2026-10-18T03:30:00Z"],
  ["Date paid: 2026-10-18", "2026-10-17T17:00:00Z"],
])("recognizes transaction date and time in %s", (date, instant) => {
  expect(parseEmail({ ...onlineReceipt, text: "Total: IDR 25,000\n" + date })).toMatchObject({
    transaction: { occurredAt: Date.parse(instant) },
  });
});

test("a failed plain text alternative blocks even a complete HTML charge", () => {
  expect(parseEmail({ ...walletReceipt, text: "Payment failed" })).toEqual({
    status: "unrecognized",
  });
});

test("matching MIME alternatives can differ in details without losing a payment reference", () => {
  expect(parseEmail({ ...onlineReceipt, html: "<p>Amount paid: USD 13.25</p>" })).toEqual(
    parseEmail(onlineReceipt),
  );
});
