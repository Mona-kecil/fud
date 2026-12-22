import { describe, expect, test } from "vitest";
import { redact, redactSender } from "./redact.ts";

describe("redact", () => {
  test.each([
    ["Rekening 1234567890", "Rekening ******7890"],
    ["Kartu 4111 1111 1111 1111", "Kartu **** **** **** 1111"],
    ["NIK: 3174012345678901", "NIK: [nik]"],
    ["Hubungi 0812-3456-7890", "Hubungi [phone]"],
    ["Kirim ke jamie.sample@contoh.test ya", "Kirim ke [email] ya"],
    ["IDR 1234567890 03 Sep 2025 08:09:10", "IDR 1234567890 03 Sep 2025 08:09:10"],
    ["123 456 789 1 January 10, 2000", "*** *** 789 1 January 10, 2000"],
    ["01 Jan 01 2000-01-01 1234567890", "01 Jan 01 2000-01-01 ******7890"],
  ])("%s", (text, masked) => {
    expect(redact(text)).toBe(masked);
  });

  test.each(["FIXTURE-REF-0001", "REF-FICTIONAL-00000000000000000000001", "A-FICT26BOOK0004"])(
    "a reference code stays whole: %s",
    (reference) => {
      expect(redact(`No. Referensi ${reference}`)).toBe(`No. Referensi ${reference}`);
    },
  );

  test("a sender keeps its domain and loses its local part", () => {
    expect(redactSender("BCA <bca@bca.co.id>")).toBe("BCA <***@bca.co.id>");
  });

  test.each(["a", "1 ", "a.", "1-", "Rp ", "1:", "@", "08.", "1 - ", "12 Sep "])(
    "256 KB of %j takes well under a second",
    (unit) => {
      const text = unit.repeat((256 * 1024) / unit.length);
      const started = performance.now();
      redact(text);
      expect(performance.now() - started).toBeLessThan(500);
    },
  );
});
