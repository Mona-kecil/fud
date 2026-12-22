import { describe, expect, test } from "vitest";
import { blank } from "./fixtures.ts";
import type { ExtractedItem } from "./model.ts";
import { isUnresolvable, pickCounterparty, resolveItem, type Unresolvable } from "./resolve.ts";

const item = (over: Partial<ExtractedItem> = {}): ExtractedItem => ({ ...blank, ...over });
const received = Date.parse("2025-09-03T08:10:00+07:00");
const context = { ownerNames: ["ALEX EXAMPLE"], receivedAt: received, zone: "WIB" } as const;
const transfer = item({
  feeText: "IDR 2,500.00",
  dateText: "03 Sep 2025",
  timeText: "08:09:10",
  parties: [
    { text: "ALEX EXAMPLE", role: "payer" },
    { text: "JAMIE SAMPLE", role: "payee" },
  ],
  referenceText: "FIXTURE-REF-0001",
  bankTransfer: true,
});

const unresolvable = (result: unknown): Unresolvable => {
  expect(isUnresolvable(result)).toBe(true);
  return result as Unresolvable;
};

describe("resolveItem", () => {
  test("turns copied text into a transaction", () => {
    expect(resolveItem(transfer, context)).toMatchObject({
      money: { amount: 3_550_000, currency: "IDR" },
      statedIdr: null,
      direction: "out",
      counterparty: "JAMIE SAMPLE",
      occurredAt: Date.parse("2025-09-03T08:09:10+07:00"),
      dateFromReceipt: false,
      reference: "FIXTURE-REF-0001",
      bankTransfer: true,
    });
  });

  test("no date falls back to the receive time", () => {
    const resolved = resolveItem(
      { ...transfer, dateText: null, timeText: null },
      { ...context, ownerNames: [] },
    );
    expect(resolved).toMatchObject({ occurredAt: received, dateFromReceipt: true });
  });

  test("a date with a time written but no date falls back to the receive time", () => {
    expect(resolveItem({ ...transfer, dateText: null }, context)).toMatchObject({
      occurredAt: received,
      dateFromReceipt: true,
    });
  });

  test("an unreadable written date is unresolvable", () => {
    expect(unresolvable(resolveItem({ ...transfer, dateText: "someday" }, context))).toMatchObject({
      reason: "date",
      text: "someday",
    });
  });

  test("a date with no time on the receive day keeps the receive time", () => {
    expect(resolveItem({ ...transfer, timeText: null }, context)).toMatchObject({
      occurredAt: received,
      dateFromReceipt: false,
    });
  });

  test("a past date with no time takes noon in the Owner's zone", () => {
    expect(
      resolveItem(
        { ...transfer, dateText: "02 Sep 2025", timeText: null },
        { ...context, zone: "WITA" },
      ),
    ).toMatchObject({
      occurredAt: Date.parse("2025-09-02T12:00:00+08:00"),
    });
  });

  test("kemarin is the day before the receive day", () => {
    expect(
      resolveItem({ ...transfer, dateText: "kemarin", timeText: null }, context),
    ).toMatchObject({
      occurredAt: Date.parse("2025-09-02T12:00:00+07:00"),
      dateFromReceipt: false,
    });
  });

  test("a time with no zone follows the Owner's zone", () => {
    expect(resolveItem(transfer, { ...context, zone: "WIT" })).toMatchObject({
      occurredAt: Date.parse("2025-09-03T08:09:10+09:00"),
    });
  });

  test("carries the passthrough fields", () => {
    const resolved = resolveItem(
      {
        ...transfer,
        accountText: "XXXX1234",
        suggestedCategoryId: "food",
        itemText: "Kopi",
        note: "lunch",
      },
      context,
    );
    expect(resolved).toMatchObject({
      accountText: "XXXX1234",
      suggestedCategoryId: "food",
      itemText: "Kopi",
      note: "lunch",
    });
  });

  test("a direction of in keeps the payer", () => {
    expect(
      resolveItem(
        item({ direction: "in", parties: [{ text: "Jamie Sample", role: "payer" }] }),
        context,
      ),
    ).toMatchObject({ direction: "in", counterparty: "Jamie Sample" });
  });
});

describe("amounts", () => {
  const amounts = (over: Partial<ExtractedItem>) =>
    resolveItem(item({ ...over, parties: [{ text: "Shop", role: "merchant" }] }), context);

  test("amount plus fee when no total is stated", () => {
    expect(amounts({ amountText: "IDR 33,000.00", feeText: "IDR 2,500.00" })).toMatchObject({
      money: { amount: 3_550_000, currency: "IDR" },
    });
  });

  test("a stated total already holds the fee", () => {
    expect(
      amounts({ amountText: "IDR 33,000.00", feeText: "IDR 2,500.00", totalText: "IDR 33,000.00" }),
    ).toMatchObject({
      money: { amount: 3_300_000, currency: "IDR" },
    });
  });

  test("a stated total beats the amount", () => {
    expect(amounts({ amountText: "IDR 30,000.00", totalText: "Rp 33.000" })).toMatchObject({
      money: { amount: 3_300_000 },
    });
  });

  test("a zero fee changes nothing", () => {
    expect(amounts({ feeText: "IDR 0.00" })).toMatchObject({ money: { amount: 3_300_000 } });
  });

  test("a foreign amount with a total in rupiah settles in rupiah", () => {
    expect(
      amounts({
        amountText: "SGD 33.00",
        totalText: "IDR 330,000.00",
        statedIdrText: "IDR 330,000.00",
      }),
    ).toMatchObject({ money: { amount: 33_000_000, currency: "IDR" }, statedIdr: null });
  });

  test("a foreign amount keeps its currency and the stated rupiah", () => {
    expect(amounts({ amountText: "USD 13.25", statedIdrText: "Rp 210.000" })).toMatchObject({
      money: { amount: 1325, currency: "USD" },
      statedIdr: 21_000_000,
    });
  });

  test("a foreign amount without a stated rupiah leaves the rate for later", () => {
    expect(amounts({ amountText: "USD 13.25" })).toMatchObject({
      money: { currency: "USD" },
      statedIdr: null,
    });
  });

  test("a fee in another currency is unresolvable", () => {
    expect(
      unresolvable(amounts({ amountText: "USD 10.00", feeText: "IDR 1,000.00" })),
    ).toMatchObject({
      reason: "feeCurrency",
    });
  });

  test("a stated rupiah in another currency is unresolvable", () => {
    expect(
      unresolvable(amounts({ amountText: "USD 10.00", statedIdrText: "SGD 14.00" })),
    ).toMatchObject({
      reason: "statedIdr",
    });
  });

  test.each([
    ["amount", { amountText: "lots" }, "lots"],
    ["amount", { amountText: "Rp 0" }, "Rp 0"],
    ["fee", { feeText: "plenty" }, "plenty"],
    ["total", { totalText: "all" }, "all"],
    ["statedIdr", { amountText: "USD 1.00", statedIdrText: "many" }, "many"],
  ] as const)("an unreadable %s is unresolvable", (reason, over, text) => {
    expect(unresolvable(amounts(over))).toMatchObject({ reason, text });
  });

  test("a bare fee counts when amount plus fee is a total the item prints", () => {
    expect(
      amounts({ amountText: "IDR 33,000.00", feeText: "2,500.00", totalText: "Rp 35.500" }),
    ).toMatchObject({ money: { amount: 3_550_000 } });
    expect(
      amounts({ amountText: "IDR 33,000.00", feeText: "2,500.00", totalText: "35,500.00" }),
    ).toMatchObject({ money: { amount: 3_550_000 } });
  });

  test("a marked total decides, whatever the bare fee", () => {
    expect(
      amounts({ amountText: "Rp 50.000", feeText: "2.000", totalText: "Rp 42.000" }),
    ).toMatchObject({ money: { amount: 4_200_000, currency: "IDR" } });
  });

  test("a bare stated rupiah may repeat a rupiah total of a foreign amount", () => {
    const item = { amountText: "SGD 33.00", totalText: "IDR 330,000.00", statedIdrText: "330,000.00" };
    expect(amounts(item)).toMatchObject({ money: { currency: "IDR" }, statedIdr: null });
    expect(unresolvable(amounts({ ...item, statedIdrText: "33.00" }))).toMatchObject({
      reason: "statedIdr",
    });
  });

  test.each([null, "33,000.00"])("a bare fee nothing checks, with total %s", (totalText) => {
    expect(
      unresolvable(amounts({ amountText: "IDR 33,000.00", feeText: "1500888", totalText })),
    ).toMatchObject({ reason: "fee", text: "1500888" });
  });

  test.each([
    ["total", "0"],
    ["total", "Rp 0"],
    ["total", "1500888"],
    ["total", "IDR -33,000.00"],
    ["total", "- Rp 10000"],
    ["total", "******7890"],
  ] as const)("a %s of %s is refused", (reason, totalText) => {
    expect(unresolvable(amounts({ totalText }))).toMatchObject({ reason, text: totalText });
  });

  test.each(["33,000.00", "35,500.00"])("a bare total of %s agrees with the figures", (totalText) => {
    expect(amounts({ feeText: "IDR 2,500.00", totalText })).toMatchObject({
      money: { currency: "IDR" },
    });
  });

  test.each(["Rp 0", "-Rp 5.000", "1500888"])("a stated rupiah of %s is refused", (text) => {
    expect(unresolvable(amounts({ amountText: "USD 13.25", statedIdrText: text }))).toMatchObject({
      reason: "statedIdr",
      text,
    });
  });

  test("a stated rupiah may repeat the total of a rupiah item", () => {
    const item = { totalText: "Rp 35.000", statedIdrText: "35.000" };
    expect(amounts(item)).toMatchObject({ money: { amount: 3_500_000 }, statedIdr: null });
  });

  test("a bare stated rupiah counts when it repeats a rupiah amount", () => {
    expect(amounts({ statedIdrText: "33,000.00" })).toMatchObject({ statedIdr: null });
    expect(unresolvable(amounts({ statedIdrText: "1500888" }))).toMatchObject({
      reason: "statedIdr",
    });
  });

  test("a discount is no fee", () => {
    expect(unresolvable(amounts({ feeText: "- Rp 10000" }))).toMatchObject({ reason: "fee" });
  });

  test("a spoken amount resolves", () => {
    expect(amounts({ amountText: "dua puluh lima ribu rupiah" })).toMatchObject({
      money: { amount: 2_500_000, currency: "IDR" },
    });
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
    expect(pickCounterparty(withMerchant, "out", ["ALEX EXAMPLE"])?.text).toBe(
      "Imaginary Cloud & Co.",
    );
  });

  test("in picks the payer", () => {
    expect(
      pickCounterparty([{ text: "Jamie Sample", role: "payer" }], "in", ["ALEX EXAMPLE"])?.text,
    ).toBe("Jamie Sample");
  });

  test("an Owner-named payer is dropped even for a deposit, so a bank stands in", () => {
    const deposit = [
      { text: "ALEX EXAMPLE", role: "payer" as const },
      { text: "BCA", role: "bank" as const },
    ];
    expect(pickCounterparty(deposit, "in", ["ALEX EXAMPLE"])?.text).toBe("BCA");
  });

  test("a non-bank party stands in before a bank", () => {
    const mixed = [
      { text: "BCA", role: "bank" as const },
      { text: "Someone", role: "other" as const },
    ];
    expect(pickCounterparty(mixed, "out", [])?.text).toBe("Someone");
  });

  test("when only the Owner is named, the Owner in the preferred role stands in", () => {
    const own = [
      { text: "ALEX EXAMPLE", role: "payer" as const },
      { text: "Alex Example", role: "payee" as const },
    ];
    expect(pickCounterparty(own, "out", ["ALEX EXAMPLE"])?.text).toBe("Alex Example");
    expect(pickCounterparty(own, "in", ["ALEX EXAMPLE"])?.text).toBe("ALEX EXAMPLE");
  });

  test("names compare without case, width or extra spaces", () => {
    const wide = [
      { text: "ＡＬＥＸ   Example", role: "payee" as const },
      { text: "Someone", role: "other" as const },
    ];
    expect(pickCounterparty(wide, "out", ["alex example"])?.text).toBe("Someone");
  });

  test("no parties returns null", () => {
    expect(pickCounterparty([], "out", [])).toBeNull();
  });

  test("a transfer between own accounts takes the Owner's name", () => {
    const only = item({ parties: [{ text: "ALEX EXAMPLE", role: "payee" }] });
    expect(resolveItem(only, context)).toMatchObject({ counterparty: "ALEX EXAMPLE" });
  });
});
