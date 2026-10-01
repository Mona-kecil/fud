import { expect, test } from "vitest";
import { slimHtml } from "../convex/emailBody";
import { klikbcaParser } from "../convex/klikbca";
import { parseEmail } from "../convex/parsers";
import {
  klikbcaFailedEmail,
  klikbcaPurchaseEmail,
  klikbcaPurchaseTransaction,
  klikbcaRefundEmail,
  klikbcaRefundTransaction,
} from "./fixtures/klikbca";

test.each([
  ["purchase", klikbcaPurchaseEmail, klikbcaPurchaseTransaction],
  ["refund", klikbcaRefundEmail, klikbcaRefundTransaction],
])("the registry reads the %s fixture", (_, email, transaction) => {
  expect(parseEmail(email)).toEqual({
    status: "parsed",
    parserId: "klikbca-debit-card",
    transaction,
  });
  expect(klikbcaParser.parse(email)).toEqual(transaction);
  expect(parseEmail({ ...email, html: slimHtml(email.html) })).toEqual(parseEmail(email));
});

test("sender matching accepts the BCA address and rejects lookalikes", () => {
  for (const sender of [
    "PasporBCA@klikbca.com",
    "PASPORBCA@KLIKBCA.COM",
    " BCA <pasporbca@klikbca.com> ",
    "< PASPORBCA@klikbca.com >",
  ]) {
    expect(klikbcaParser.matchesSender(sender)).toBe(true);
  }
  for (const sender of [
    "PasporBCA@klikbca.com.fake",
    "other@klikbca.com",
    "Other <other@klikbca.com>",
    "PasporBCA@klikbca.com>",
    "<PasporBCA@klikbca.com> extra",
    "BCA <PasporBCA@klikbca.com> <other@example.com>",
  ]) {
    expect(klikbcaParser.matchesSender(sender)).toBe(false);
    expect(parseEmail({ ...klikbcaPurchaseEmail, from: sender })).toEqual({
      status: "unrecognized",
    });
  }
});

test("failed purchases and subjects outside this reader return null without reading fields", () => {
  expect(klikbcaParser.parse(klikbcaFailedEmail)).toBeNull();
  expect(parseEmail(klikbcaFailedEmail)).toEqual({ status: "unrecognized" });
  for (const subject of [klikbcaFailedEmail.subject, "Your login code", "Informasi Transaksi"]) {
    expect(klikbcaParser.parse({ ...klikbcaPurchaseEmail, subject, html: undefined })).toBeNull();
  }
});

test.each(["TIDAK BERHASIL", "GAGAL", "Failed"])(
  "a purchase with a %s body returns null",
  (status) => {
    const html = klikbcaPurchaseEmail.html.replace(
      "Terima kasih telah bertransaksi menggunakan",
      status,
    );
    expect(klikbcaParser.parse({ ...klikbcaPurchaseEmail, html })).toBeNull();
  },
);

test.each([klikbcaPurchaseEmail, klikbcaRefundEmail])("a zero amount returns null", (email) => {
  const html = email.html.replace(/IDR (?:42\.750|8\.250)/, "IDR 0");
  expect(klikbcaParser.parse({ ...email, html })).toBeNull();
});

test.each([
  ["IDR 33.000,25", 3_300_025, "IDR"],
  ["IDR 33000", 3_300_000, "IDR"],
  ["USD 19", 1_900, "USD"],
  ["USD 19,25", 1_925, "USD"],
])("amount %s keeps the displayed currency and hundredths", (amount, amountMinor, currency) => {
  const html = klikbcaPurchaseEmail.html.replace("IDR 42.750", amount);
  expect(klikbcaParser.parse({ ...klikbcaPurchaseEmail, html })).toEqual({
    ...klikbcaPurchaseTransaction,
    amountMinor,
    currency,
  });
});

test.each([
  "Januari",
  "Februari",
  "Maret",
  "April",
  "Mei",
  "Juni",
  "Juli",
  "Agustus",
  "September",
  "Oktober",
  "November",
  "Desember",
])("Waktu reads the Indonesian month %s as UTC+7", (month) => {
  const monthIndex = [
    "Januari",
    "Februari",
    "Maret",
    "April",
    "Mei",
    "Juni",
    "Juli",
    "Agustus",
    "September",
    "Oktober",
    "November",
    "Desember",
  ].indexOf(month);
  const html = klikbcaPurchaseEmail.html.replace("03-09-2025", `03 ${month} 2025`);
  expect(klikbcaParser.parse({ ...klikbcaPurchaseEmail, html })).toEqual({
    ...klikbcaPurchaseTransaction,
    occurredAt: Date.UTC(2025, monthIndex, 3, 1, 9, 10),
  });
});

test("WIB midnight falls on the preceding UTC day", () => {
  const html = klikbcaPurchaseEmail.html.replace("03-09-2025 08:09:10", "01-01-2025 00:09:10");
  expect(klikbcaParser.parse({ ...klikbcaPurchaseEmail, html })).toEqual({
    ...klikbcaPurchaseTransaction,
    occurredAt: Date.UTC(2024, 11, 31, 17, 9, 10),
  });
});

test("merchant text decodes entities and retains the merchant description", () => {
  const html = klikbcaPurchaseEmail.html.replace(
    "Fable &amp; Fern Cafe * ORDER-TEST-47",
    "  Fable&nbsp;&amp; <b>Fern</b> &#x43;afe &#67;ourt &quot;Annex&quot;  ",
  );
  expect(klikbcaParser.parse({ ...klikbcaPurchaseEmail, html })).toEqual({
    ...klikbcaPurchaseTransaction,
    counterparty: 'Fable & Fern Cafe Court "Annex"',
  });
});

test("a failure word in the merchant name does not change the purchase status", () => {
  const html = klikbcaPurchaseEmail.html.replace(
    "Fable &amp; Fern Cafe * ORDER-TEST-47",
    "Failed Fictional Store",
  );
  expect(klikbcaParser.parse({ ...klikbcaPurchaseEmail, html })).toEqual({
    ...klikbcaPurchaseTransaction,
    counterparty: "Failed Fictional Store",
  });
});

test.each([
  ["Nilai Transaksi", "Other Amount", "Missing Nilai Transaksi"],
  ["Merchant", "Other Name", "Missing Merchant"],
  ["Waktu", "Other Date", "Missing Waktu"],
  ["IDR 42.750", "IDR 42.75", "Invalid Nilai Transaksi"],
  ["IDR 42.750", "IDR -42.750", "Invalid Nilai Transaksi"],
  ["IDR 42.750", "IDR 42.750,1", "Invalid Nilai Transaksi"],
  ["IDR 42.750", "IDR 999999999999999999", "Invalid Nilai Transaksi"],
  ["IDR 42.750", "Rp 42.750", "Invalid Nilai Transaksi"],
  ["03-09-2025", "31-09-2025", "Invalid Waktu"],
  ["03-09-2025", "29-02-2025", "Invalid Waktu"],
  ["03-09-2025", "03-13-2025", "Invalid Waktu"],
  ["03-09-2025", "03 Unknown 2025", "Invalid Waktu"],
  ["08:09:10", "24:09:10", "Invalid Waktu"],
  ["08:09:10", "08:60:10", "Invalid Waktu"],
  ["08:09:10", "08:09:60", "Invalid Waktu"],
  ["WIB", "UTC", "Invalid Waktu"],
])("malformed fields fail with a reason that omits values", (value, replacement, reason) => {
  const html = klikbcaPurchaseEmail.html.replace(value, replacement);
  expect(parseEmail({ ...klikbcaPurchaseEmail, html })).toEqual({ status: "failed", reason });
});

test("a malformed refund fails without falling back to a purchase", () => {
  const html = klikbcaRefundEmail.html.replace(
    "dana Anda telah dikembalikan",
    "dana sedang diproses",
  );
  expect(parseEmail({ ...klikbcaRefundEmail, html })).toEqual({
    status: "failed",
    reason: "Missing refund confirmation",
  });
});

test("owned subjects with missing HTML fail", () => {
  expect(parseEmail({ ...klikbcaPurchaseEmail, html: undefined })).toEqual({
    status: "failed",
    reason: "Missing HTML",
  });
});

test("a duplicate field fails instead of overwriting the amount", () => {
  const html = klikbcaPurchaseEmail.html.replace(
    "</body>",
    "<p>Nilai Transaksi</p><p>: IDR 1.000</p></body>",
  );
  expect(parseEmail({ ...klikbcaPurchaseEmail, html })).toEqual({
    status: "failed",
    reason: "Duplicate transaction field",
  });
});

test.each(["Biaya", "Biaya Transaksi"])("%s in the same currency enters the total", (label) => {
  const html = klikbcaPurchaseEmail.html.replace(
    "</body>",
    `<p>${label}</p><p>: IDR 1.250,25</p></body>`,
  );
  expect(klikbcaParser.parse({ ...klikbcaPurchaseEmail, html })).toEqual({
    ...klikbcaPurchaseTransaction,
    amountMinor: 4_400_025,
  });
});

test("a fee in another currency fails", () => {
  const html = klikbcaPurchaseEmail.html.replace("</body>", "<p>Biaya</p><p>: USD 1</p></body>");
  expect(parseEmail({ ...klikbcaPurchaseEmail, html })).toEqual({
    status: "failed",
    reason: "Fee currency mismatch",
  });
});

test("a literal CURRENCY_CODE reads as rupiah", () => {
  const html = klikbcaPurchaseEmail.html.replace("IDR 42.750", "CURRENCY_CODE 42.750");
  expect(klikbcaParser.parse({ ...klikbcaPurchaseEmail, html })).toEqual(
    klikbcaPurchaseTransaction,
  );
});
