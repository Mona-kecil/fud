import { describe, expect, test } from "bun:test";
import { jakartaDate, parseDateTime } from "./dates";
import { appearsVerbatim, ground } from "./ground";
import { parseMoney, parseNumber, resolveMoney } from "./money";
import type { RawItem } from "./prompt";
import { parseSpokenNumber } from "./numberwords";
import { pickCounterparty, relativeDay, resolveItem } from "./resolve";

describe("parseMoney", () => {
  test.each([
    ["IDR 33,000.00", 3_300_000, "IDR"],
    ["IDR 42,750.25", 4_275_025, "IDR"],
    ["Rp 275.000", 27_500_000, "IDR"],
    ["Rp&nbsp;275.000".replace("&nbsp;", " "), 27_500_000, "IDR"],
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
  ])("%s", (text, amount, currency) => {
    expect(parseMoney(text)).toEqual({ amount, currency });
  });

  test("a figure without a marker takes the fallback currency", () => {
    expect(parseMoney("2,500.00", "IDR")).toEqual({ amount: 250_000, currency: "IDR" });
    expect(() => parseMoney("2,500.00")).toThrow("No currency");
  });

  test.each(["", "Rp", "IDR abc"])("rejects %j", (text) => {
    expect(() => parseMoney(text)).toThrow();
  });

  test("rejects fractions finer than the currency", () => {
    expect(() => parseNumber("12.345,678", 2)).toThrow("Too many decimals");
  });

  test("groups of three digits after one mark are thousands", () => {
    expect(parseNumber("33,000", 2)).toBe(3_300_000);
    expect(parseNumber("33.000", 2)).toBe(3_300_000);
    expect(parseNumber("33.00", 2)).toBe(3300);
    expect(parseNumber("33.5", 2)).toBe(3350);
  });
});

describe("resolveMoney", () => {
  test("amount plus fee when no total is stated", () => {
    expect(resolveMoney({ amountText: "IDR 33,000.00", feeText: "IDR 2,500.00" }).money).toEqual({
      amount: 3_550_000,
      currency: "IDR",
    });
  });

  test("a stated total already holds the fee", () => {
    expect(
      resolveMoney({ amountText: "IDR 33,000.00", feeText: "IDR 2,500.00", totalText: "IDR 33,000.00" }).money.amount,
    ).toBe(3_300_000);
  });

  test("a zero fee changes nothing", () => {
    expect(resolveMoney({ amountText: "IDR 33,000.00", feeText: "IDR 0.00" }).money.amount).toBe(3_300_000);
  });

  test("a foreign amount with a stated total in rupiah settles in rupiah", () => {
    expect(
      resolveMoney({ amountText: "SGD 33.00", totalText: "IDR 330,000.00", statedIdrText: "IDR 330,000.00" }),
    ).toEqual({ money: { amount: 33_000_000, currency: "IDR" }, idr: null });
  });

  test("a foreign amount keeps its currency and the stated rupiah", () => {
    expect(resolveMoney({ amountText: "USD 13.25", statedIdrText: "Rp 210.000" })).toEqual({
      money: { amount: 1325, currency: "USD" },
      idr: 21_000_000,
    });
  });

  test("a fee in another currency fails", () => {
    expect(() => resolveMoney({ amountText: "USD 10.00", feeText: "IDR 1,000.00" })).toThrow("Fee currency");
  });
});

describe("parseDateTime", () => {
  const at = (iso: string) => Date.parse(iso);
  test.each([
    ["03 Sep 2025", "08:09:10", "2025-09-03T08:09:10+07:00"],
    ["03 Mei 2025", "08:09:10", "2025-05-03T08:09:10+07:00"],
    ["17 Agustus 2025", null, "2025-08-17T12:00:00+07:00"],
    ["04-09-2025", "08:12:13 WIB", "2025-09-04T08:12:13+07:00"],
    ["18 Oktober 2026", "12:06:55 WIB", "2026-10-18T12:06:55+07:00"],
    ["02 Oct 26", "12:30 +0700", "2026-10-02T12:30:00+07:00"],
    ["14 February 2023 at", "00.12.34 GMT+7", "2023-02-14T00:12:34+07:00"],
    ["2026-10-18T05:01:00Z", null, "2026-10-18T05:01:00Z"],
    ["2026-10-18", "12:00 WITA", "2026-10-18T12:00:00+08:00"],
    ["October 18, 2026", "21:30 -05:00", "2026-10-18T21:30:00-05:00"],
    ["18/10/2026", "07:05", "2026-10-18T07:05:00+07:00"],
  ])("%s %s", (dateText, timeText, iso) => {
    expect(parseDateTime(dateText, timeText)).toBe(at(iso));
  });

  test("a time past midnight in Jakarta keeps the Jakarta day", () => {
    expect(jakartaDate(parseDateTime("14 February 2023", "00.12.34 GMT+7")!)).toBe("2023-02-14");
  });

  test("no readable day returns null", () => {
    expect(parseDateTime("kemarin", null)).toBeNull();
    expect(parseDateTime(null, "08:00")).toBeNull();
  });
});

describe("pickCounterparty", () => {
  const parties = [
    { text: "ALEX EXAMPLE", role: "payer" as const },
    { text: "JAMIE SAMPLE", role: "payee" as const },
    { text: "Fiction Bank", role: "bank" as const },
  ];

  test("out picks the payee and ignores the Owner", () => {
    expect(pickCounterparty(parties, "out", ["alex  example"])?.text).toBe("JAMIE SAMPLE");
  });

  test("a merchant beats a payee for out", () => {
    const withMerchant = [...parties, { text: "Imaginary Cloud & Co.", role: "merchant" as const }];
    expect(pickCounterparty(withMerchant, "out", ["ALEX EXAMPLE"])?.text).toBe("Imaginary Cloud & Co.");
  });

  test("in picks the payer", () => {
    expect(pickCounterparty([{ text: "Jamie Sample", role: "payer" }], "in", ["ALEX EXAMPLE"])?.text).toBe(
      "Jamie Sample",
    );
  });

  test("an Owner-named payee is dropped even for a deposit, so a bank stands in", () => {
    const deposit = [
      { text: "ALEX EXAMPLE", role: "payer" as const },
      { text: "BCA", role: "bank" as const },
    ];
    expect(pickCounterparty(deposit, "in", ["ALEX EXAMPLE"])?.text).toBe("BCA");
  });

  test("only the Owner named returns null", () => {
    expect(pickCounterparty([{ text: "ALEX EXAMPLE", role: "payee" }], "out", ["ALEX EXAMPLE"])).toBeNull();
  });
});

describe("ground", () => {
  const text = "Amount | : | IDR 33,000.00\nPayment to | : | Fable & Fern Cafe\nDate | 03 Sep 2025\n08:09:10";
  const raw: RawItem = {
    amountText: "IDR 33,000.00",
    dateText: "03 Sep 2025",
    timeText: "08:09:10",
    direction: "out",
    parties: [{ text: "Fable & Fern Cafe", role: "merchant" }],
    bankTransfer: false,
  };

  test("copied text passes, whitespace aside", () => {
    expect(ground(raw, "Fable &  Fern Cafe", text)).toEqual({ failed: [], passed: true });
    expect(appearsVerbatim("a b\n c", "a  b c")).toBe(true);
  });

  test("a converted amount fails", () => {
    expect(ground({ ...raw, amountText: "IDR 33000" }, "Fable & Fern Cafe", text).failed).toEqual(["amountText"]);
  });

  test("a recased or invented party fails", () => {
    expect(ground(raw, "fable & fern cafe", text).failed).toEqual(["party"]);
  });

  test("an unset field is not checked", () => {
    expect(ground({ ...raw, dateText: null, timeText: null }, "Fable & Fern Cafe", text).passed).toBe(true);
  });
});

describe("resolveItem", () => {
  const raw: RawItem = {
    amountText: "IDR 33,000.00",
    feeText: "IDR 2,500.00",
    dateText: "03 Sep 2025",
    timeText: "08:09:10",
    direction: "out",
    parties: [
      { text: "ALEX EXAMPLE", role: "payer" },
      { text: "JAMIE SAMPLE", role: "payee" },
    ],
    referenceText: "FIXTURE-REF-0001",
    bankTransfer: true,
  };

  test("turns copied text into a transaction", () => {
    const received = Date.parse("2025-09-03T08:10:00+07:00");
    const item = resolveItem(raw, { receivedAt: received, owners: ["ALEX EXAMPLE"] });
    expect(item).toMatchObject({
      amountMinor: 3_550_000,
      currency: "IDR",
      direction: "out",
      counterparty: "JAMIE SAMPLE",
      occurredAt: Date.parse("2025-09-03T08:09:10+07:00"),
      dateFromReceipt: false,
      reference: "FIXTURE-REF-0001",
      bankTransfer: true,
    });
  });

  test("no date falls back to the receive time", () => {
    const received = Date.parse("2025-09-03T08:10:00+07:00");
    const item = resolveItem({ ...raw, dateText: null, timeText: null }, { receivedAt: received, owners: [] });
    expect(item.occurredAt).toBe(received);
    expect(item.dateFromReceipt).toBe(true);
  });

  test("an unreadable written date throws", () => {
    expect(() => resolveItem({ ...raw, dateText: "someday" }, { receivedAt: 0, owners: [] })).toThrow("Unreadable date");
  });
});

describe("parseSpokenNumber", () => {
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

  test.each(["", "rupiah", "dua puluh kopi"])("rejects %j", (words) => {
    expect(() => parseSpokenNumber(words)).toThrow();
  });

  test("parseMoney reads spoken rupiah as minor units", () => {
    expect(parseMoney("dua puluh lima ribu rupiah")).toEqual({ amount: 2_500_000, currency: "IDR" });
    expect(parseMoney("25 ribu")).toEqual({ amount: 2_500_000, currency: "IDR" });
    expect(parseMoney("seratus lima puluh ribu")).toEqual({ amount: 15_000_000, currency: "IDR" });
  });

  test("relative spoken dates follow the receive time", () => {
    const received = Date.parse("2026-12-21T09:00:00+07:00");
    expect(relativeDay("hari ini", received)).toBe(received);
    expect(relativeDay("kemarin", received)).toBe(received - 86_400_000);
    expect(relativeDay("03 Sep 2025", received)).toBeNull();
  });
});
