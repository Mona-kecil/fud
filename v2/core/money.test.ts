import { describe, expect, test } from "vitest";
import {
  decimalsOf,
  formatAmount,
  formatIdrCompact,
  formatNet,
  parseMoney,
  parseNumber,
  parseSpokenNumber,
} from "./money.ts";

describe("parseMoney", () => {
  test.each([
    ["IDR 33,000.00", 3_300_000, "IDR"],
    ["IDR 42,750.25", 4_275_025, "IDR"],
    ["Rp 275.000", 27_500_000, "IDR"],
    ["Rp\u00a0275.000", 27_500_000, "IDR"],
    ["Rp48.500", 4_850_000, "IDR"],
    ["Rp.1.234.567,00", 123_456_700, "IDR"],
    ["Rp 49.500,00", 4_950_000, "IDR"],
    ["RP 5000", 500_000, "IDR"],
    ["IDR 8.250", 825_000, "IDR"],
    ["IDR 1,250,000.00", 125_000_000, "IDR"],
    ["Rp 12.345,67", 1_234_567, "IDR"],
    ["USD 13.25", 1325, "USD"],
    ["SGD 33.00", 3300, "SGD"],
    ["EUR 1.234,50", 123_450, "EUR"],
    ["149.50 USD", 14_950, "USD"],
    ["Total: USD 23.50", 2350, "USD"],
    ["MYR 49.76", 4976, "MYR"],
    ["JPY 1,500", 1500, "JPY"],
    ["Rp 50.000.", 5_000_000, "IDR"],
    ["50.000 IDR", 5_000_000, "IDR"],
    ["Rp 0", 0, "IDR"],
    ["(Rp 50.000)", 5_000_000, "IDR"],
    ["Total:Rp 50.000", 5_000_000, "IDR"],
    ["Total-Rp 50.000", 5_000_000, "IDR"],
    ["Debit/Rp 50.000", 5_000_000, "IDR"],
    ["50.000 IDR/bulan", 5_000_000, "IDR"],
    ["Pulsa 50 ribu IDR 51,500.00", 5_150_000, "IDR"],
    ["5 IDR 50,000.00", 5_000_000, "IDR"],
    ["IDR 50000 202509", 5_000_000, "IDR"],
    ["Rp 80950 - 10000", 8_095_000, "IDR"],
    ["+Rp 50.000", 5_000_000, "IDR"],
    ["+IDR 50,000.00", 5_000_000, "IDR"],
    ["Cicilan Rp 100000 / 200000", 10_000_000, "IDR"],
  ])("%s", (text, amount, currency) => {
    expect(parseMoney(text)).toEqual({ amount, currency });
  });

  test.each([
    ["Order 5 IDR 50,000.00", 5_000_000, "IDR"],
    ["2 item Rp 5.000", 500_000, "IDR"],
    ["Qty 2 Rp 5.000", 500_000, "IDR"],
    ["Order 5 total 50.000 IDR", 5_000_000, "IDR"],
    ["1x Kopi USD 13.25", 1325, "USD"],
    ["Total - Rp 5.000", 500_000, "IDR"],
    ["50.000 IDR 2 item", 5_000_000, "IDR"],
  ])("the marker picks its number: %s", (text, amount, currency) => {
    expect(parseMoney(text)).toEqual({ amount, currency });
    expect(parseMoney(text, "IDR")).toEqual({ amount, currency });
  });

  test.each([
    "- Rp 10000",
    "-Rp 5.000",
    "Diskon -IDR 5,000.00",
    "– Rp 5.000",
    "Rp - 5.000",
    "(- Rp 5.000)",
    "-25 ribu",
    "- Rp 2 juta",
  ])(
    "a minus before the marker is no amount: %s",
    (text) => {
      expect(parseMoney(text)).toBeNull();
      expect(parseMoney(text, "IDR")).toBeNull();
    },
  );

  test.each([
    "50000 IDR 2 item",
    "Order 5 IDR 50000",
    "Token PLN 20 Rp 20.000",
    "USD 5.00 Rp 80.000",
    "Rp 50.000 Rp 5.000",
    "Rp 25 ribu + Rp 2.000",
    "USD 5 juta",
    "Total Rp 25rb",
    "Rp 50000 Biaya Rp 2.500",
    "USD 50 (fee USD 2.50)",
    "Diskon: - Rp 10.000",
    "Diskon = -Rp 5.000",
    "satu",
    "Ambil satu",
    "dua puluh lima",
  ])("two readings, or a word that may not be money, are no amount: %s", (text) => {
    expect(parseMoney(text)).toBeNull();
    expect(parseMoney(text, "IDR")).toBeNull();
  });

  test("masked digits are no figure", () => {
    expect(parseMoney("******7890", "IDR")).toBeNull();
    expect(parseMoney("IDR ******0000")).toBeNull();
    expect(parseMoney("**** **** **** 1111", "IDR")).toBeNull();
    expect(parseMoney("••••7890", "IDR")).toBeNull();
    expect(parseMoney("IDR ••••0000")).toBeNull();
  });

  test("a figure without a marker takes the fallback currency", () => {
    expect(parseMoney("2,500.00", "IDR")).toEqual({ amount: 250_000, currency: "IDR" });
    expect(parseMoney("2,500.00")).toBeNull();
  });

  test.each(["", "Rp", "IDR abc", "-", "Rp -5.000"])("rejects %j", (text) => {
    expect(parseMoney(text)).toBeNull();
  });

  test("a negative figure is no amount", () => {
    expect(parseMoney("-5.000", "IDR")).toBeNull();
    expect(parseMoney("IDR −5.000")).toBeNull();
  });

  test("a three-letter word that is no currency is not a marker", () => {
    expect(parseMoney("Via 50.000")).toBeNull();
    expect(parseMoney("Via 50.000", "IDR")).toEqual({ amount: 5_000_000, currency: "IDR" });
  });

  test("a marker on both sides of the figure picks the one before it", () => {
    expect(parseMoney("USD 10.00 IDR")).toEqual({ amount: 1000, currency: "USD" });
  });
});

describe("parseNumber", () => {
  test("rejects fractions finer than the currency", () => {
    expect(parseNumber("12.345,678", 2)).toBeNull();
  });

  test("keeps trailing zeros past the currency's decimals", () => {
    expect(parseNumber("12.50000", 2)).toBe(1250);
    expect(parseNumber("12,5000", 2)).toBe(1250);
  });

  test("groups of three digits after one mark are thousands", () => {
    expect(parseNumber("33,000", 2)).toBe(3_300_000);
    expect(parseNumber("33.000", 2)).toBe(3_300_000);
    expect(parseNumber("33.00", 2)).toBe(3300);
    expect(parseNumber("33.5", 2)).toBe(3350);
    expect(parseNumber("1.500", 0)).toBe(1500);
  });

  test("a zero before one mark and three digits is a fraction", () => {
    expect(parseNumber("0.500", 2)).toBe(50);
  });

  test("a figure longer than a group before one mark and three digits is no amount", () => {
    expect(parseNumber("1234.567", 2)).toBeNull();
  });

  test("grouping marks must sit every three digits", () => {
    expect(parseNumber("1.23.456", 2)).toBeNull();
    expect(parseNumber("1.2345.678", 2)).toBeNull();
    expect(parseNumber("1,234.567,89", 2)).toBeNull();
    expect(parseNumber("1,234,567.89", 2)).toBe(123_456_789);
  });

  test("the last of two different marks is the decimal mark", () => {
    expect(parseNumber("1.234,5", 2)).toBe(123_450);
    expect(parseNumber("1,234.5", 2)).toBe(123_450);
  });

  test("a figure beyond the safe integers is no amount", () => {
    expect(parseNumber("99999999999999999999", 2)).toBeNull();
  });

  test("a leading or trailing mark is no amount", () => {
    expect(parseNumber(".5", 2)).toBeNull();
    expect(parseNumber("5.", 2)).toBeNull();
  });

  test("decimalsOf", () => {
    expect(decimalsOf("IDR")).toBe(2);
    expect(decimalsOf("JPY")).toBe(0);
  });
});

describe("spoken amounts", () => {
  test.each([
    ["dua puluh lima ribu", 25_000],
    ["seratus lima puluh ribu", 150_000],
    ["satu juta dua ratus ribu", 1_200_000],
    ["seribu", 1000],
    ["sejuta", 1_000_000],
    ["sepuluh ribu", 10_000],
    ["sebelas ribu", 11_000],
    ["dua belas ribu rupiah", 12_000],
    ["tiga ratus lima puluh", 350],
    ["dua ratus lima", 205],
    ["seribu lima ratus", 1500],
    ["dua juta lima ratus ribu", 2_500_000],
    ["seratus juta", 100_000_000],
    ["semiliar", 1_000_000_000],
    ["25 ribu", 25_000],
    ["lima puluh ribu rupiah.", 50_000],
    ["sembilan puluh sembilan ribu sembilan ratus sembilan puluh sembilan", 99_999],
  ])("%s", (words, value) => {
    expect(parseSpokenNumber(words)).toBe(value);
  });

  test.each(["", "rupiah", "dua puluh kopi"])("parseSpokenNumber rejects %j", (words) => {
    expect(parseSpokenNumber(words)).toBeNull();
  });

  test("parseMoney reads spoken rupiah as minor units", () => {
    expect(parseMoney("dua puluh lima ribu rupiah")).toEqual({
      amount: 2_500_000,
      currency: "IDR",
    });
    expect(parseMoney("25 ribu")).toEqual({ amount: 2_500_000, currency: "IDR" });
    expect(parseMoney("seratus lima puluh ribu")).toEqual({ amount: 15_000_000, currency: "IDR" });
    expect(parseMoney("dua ratus 50 ribu")).toEqual({ amount: 25_000_000, currency: "IDR" });
  });

  test.each([
    ["2,5 juta", 250_000_000],
    ["1.5 juta", 150_000_000],
    ["25rb", 2_500_000],
    ["Rp 25 rb", 2_500_000],
    ["2,5jt", 250_000_000],
    ["1,25 juta rupiah", 125_000_000],
  ])("a decimal before a scale word: %s", (text, amount) => {
    expect(parseMoney(text)).toEqual({ amount, currency: "IDR" });
  });

  test("a decimal scale that is not a whole rupiah is no amount", () => {
    expect(parseMoney("1,2345 ribu")).toBeNull();
  });
});

describe("display", () => {
  test("IDR groups with dots and drops decimals", () => {
    expect(formatAmount(19_700_000)).toBe("Rp 197.000");
    expect(formatAmount(3_300_000)).toBe("Rp 33.000");
    expect(formatAmount(0)).toBe("Rp 0");
    expect(formatAmount(99)).toBe("Rp 1");
    expect(formatAmount(49)).toBe("Rp 0");
    expect(formatAmount(123_456_700_000)).toBe("Rp 1.234.567.000");
  });

  test("other currencies keep their decimals with an id-ID comma", () => {
    expect(formatAmount(1250, "USD")).toBe("USD 12,50");
    expect(formatAmount(123_450, "EUR")).toBe("EUR 1.234,50");
    expect(formatAmount(1500, "JPY")).toBe("JPY 1.500");
  });

  test("an unsigned amount hides a negative sign and a net amount shows it", () => {
    expect(formatAmount(-3_300_000)).toBe("Rp 33.000");
    expect(formatNet(-3_300_000)).toBe("−Rp 33.000");
    expect(formatNet(3_300_000)).toBe("Rp 33.000");
    expect(formatNet(1250, "USD")).toBe("USD 12,50");
    expect(formatNet(-1250, "USD")).toBe("−USD 12,50");
  });

  test("a net amount that rounds to zero carries no sign", () => {
    expect(formatNet(-40)).toBe("Rp 0");
  });

  test("compact reads juta and ribu", () => {
    expect(formatIdrCompact(250_000_000)).toBe("Rp 2,5 jt");
    expect(formatIdrCompact(1_500_000_000)).toBe("Rp 15 jt");
    expect(formatIdrCompact(1_234_000_000)).toBe("Rp 12,3 jt");
    expect(formatIdrCompact(123_456_700_000)).toBe("Rp 1.234,6 jt");
    expect(formatIdrCompact(12_345_000)).toBe("Rp 123 rb");
    expect(formatIdrCompact(150_000)).toBe("Rp 2 rb");
    expect(formatIdrCompact(100_000)).toBe("Rp 1 rb");
    expect(formatIdrCompact(9_900)).toBe("Rp 99");
    expect(formatIdrCompact(-250_000_000)).toBe("−Rp 2,5 jt");
  });
});

// Three decimals: a dot before three digits is a decimal mark, not a thousands mark.
test.each([
  ["KWD 1.500", 1_500, "KWD"],
  ["BHD 0.125", 125, "BHD"],
  ["OMR 12.5", 12_500, "OMR"],
  ["JOD 1,234.500", 1_234_500, "JOD"],
  ["TND 1.234,500", 1_234_500, "TND"],
])("parseMoney(%s) is %i thousandths", (text, amount, currency) => {
  expect(parseMoney(text)).toEqual({ amount, currency });
});

test("a comma before three digits of a dinar can mean two amounts, so it means none", () => {
  expect(parseMoney("TND 1,500")).toBeNull();
  expect(parseMoney("KWD 1,500,000")).toEqual({ amount: 1_500_000_000, currency: "KWD" });
});
