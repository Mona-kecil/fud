import { describe, expect, test } from "vitest";
import { redact, redactSender } from "./redact.ts";

describe("redact", () => {
  test.each([
    ["Rekening 1234567890", "Rekening ******7890"],
    ["Kartu 4111 1111 1111 1111", "Kartu **** **** **** 1111"],
    ["NIK: 3174012345678901", "NIK: [nik]"],
    ["Hubungi 0812-3456-7890", "Hubungi [phone]"],
    ["Kirim ke jamie.sample@contoh.test ya", "Kirim ke [email] ya"],
    ["IDR 1000000000 03 Sep 2025 08:09:10", "IDR 1000000000 03 Sep 2025 08:09:10"],
    ["Mandiri Tabungan IDR 1320012345678", "Mandiri Tabungan IDR *********5678"],
    ["IDPEL PLN | 512345678901", "IDPEL PLN | ********8901"],
    ["Try 628123456789", "Try [phone]"],
    ["Currency | IDR | 123 456 789 012", "Currency | IDR | *** *** **9 012"],
    ["Hubungi 081234567890,081398765432", "Hubungi [phone],[phone]"],
    ["0812-3456-7890,0813-9876-5432", "[phone],[phone]"],
    ["Card 4111 1111 1111 1111,0928", "Card **** **** **** 1111,0928"],
    ["IDR 50000 081234567890", "IDR 50000 [phone]"],
    ["GOPAY-081234567890", "GOPAY-[phone]"],
    ["BCA-62.812.345.678", "BCA-[phone]"],
    ["Rekening 1234.01.012345.53.6", "Rekening ****.**.*****5.53.6"],
    ["OVO_0812-3456-7890.", "OVO_[phone]."],
    ["BCA-1234567890", "BCA-******7890"],
    ["Rekening/1234567890123", "Rekening/*********0123"],
    ["Rekening: 1234/5678/9012", "Rekening: ****/****/9012"],
    ["Rekening 1234_5678_9012", "Rekening ****_****_9012"],
    ["Rekening 1234.5678.9012", "Rekening ****.****.9012"],
    ["Rekening 1234\u20135678\u20139012", "Rekening ****\u2013****\u20139012"],
    ["NIK\n3174012345678901", "NIK\n[nik]"],
    ["No. KTP |\n| 3174 0123 4567 8901", "No. KTP |\n| [nik]"],
    ['Ke "budi.santoso"@gmail.com', "Ke [email]"],
    ["123 456 789 1 January 10, 2000", "*** *** 789 1 January 10, 2000"],
    ["01 Jan 01 2000-01-01 1234567890", "01 Jan 01 2000-01-01 ******7890"],
  ])("%s", (text, masked) => {
    expect(redact(text)).toBe(masked);
  });

  test.each([
    "1000000000 IDR",
    "1000000000.00 IDR",
    "Rp 1320012345",
    "Rp \u22125000000000",
    "IDR -5000000000",
    // The price of the round-million rule: an account ending in six zeros reads as money.
    "Tabungan IDR 1320000000000",
    "09-25-2025 - 10-25-2025",
    "9/25/25 - 10/25/25",
    "10/2025 - 11/2025",
    "1.234.567.890",
    "2025/10 - 2025/11",
  ])("an amount or a date stays: %s", (text) => {
    expect(redact(text)).toBe(text);
  });

  test.each([
    "FIXTURE-REF-0001",
    "REF-FICTIONAL-00000000000000000000001",
    "A-FICT26BOOK0004",
    "A-BOOK1X",
    "INV/2026/10/ABC123",
    "INV/20251003/MPL/3456789012",
    "INV/2025/10/03/000123456",
  ])(
    "a reference code stays whole: %s",
    (reference) => {
      expect(redact(`No. Referensi ${reference}`)).toBe(`No. Referensi ${reference}`);
    },
  );

  test("a sender with a quoted local part loses it too", () => {
    expect(redactSender('"budi santoso"@gmail.com')).toBe("***@gmail.com");
  });

  test("a sender keeps its domain and loses its local part", () => {
    expect(redactSender("BCA <bca@bca.co.id>")).toBe("BCA <***@bca.co.id>");
  });

  test.each([
    "a",
    "1 ",
    "a.",
    "1-",
    "Rp ",
    "1:",
    "@",
    "08.",
    "1 - ",
    "12 Sep ",
    '"',
    '"@',
    "IDR ",
    "a-",
    "1_",
    "1/",
    "1,",
    "IDR 1 ",
    "-1234567890",
    "NIK\n",
  ])(
    "256 KB of %j takes well under a second",
    (unit) => {
      const text = unit.repeat((256 * 1024) / unit.length);
      const started = performance.now();
      redact(text);
      expect(performance.now() - started).toBeLessThan(500);
    },
  );
});
