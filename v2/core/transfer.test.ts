import { describe, expect, test } from "vitest";
import { category, lookupOf, minor, row } from "./fixtures.ts";
import type { Settings as AllSettings, Transaction } from "./model.ts";
import { transferChecks, transferQuestion } from "./transfer.ts";

type Settings = Pick<AllSettings, "transferCheckMinIdr">;

const settings: Settings = { transferCheckMinIdr: minor(25_000_000) };
const lookup = lookupOf(
  [category("people", "spending"), category("own", "internal")],
  [
    ["JAMIE SAMPLE", "people"],
    ["MYBANK", "own"],
    ["STRANGER", null],
  ],
);
const transfer = (over: Partial<Transaction> = {}) =>
  row({
    payeeKey: "STRANGER",
    counterparty: "Stranger",
    bankTransfer: true,
    money: { amount: minor(25_000_000), currency: "IDR" },
    ...over,
  });

describe("transferQuestion", () => {
  test("an unresolved IDR bank transfer out asks whether it went to the Owner's own account", () => {
    expect(transferQuestion(transfer(), lookup, settings)).toBe("toOwnAccount");
  });

  test("an unresolved IDR bank transfer in asks whether it came from the Owner's own account", () => {
    expect(transferQuestion(transfer({ direction: "in" }), lookup, settings)).toBe(
      "fromOwnAccount",
    );
  });

  test("a payee not yet seen counts as unresolved", () => {
    expect(transferQuestion(transfer({ payeeKey: "NEW PAYEE" }), lookup, settings)).toBe(
      "toOwnAccount",
    );
  });

  test("the minimum is inclusive", () => {
    const below = { amount: minor(24_999_999), currency: "IDR" };
    expect(transferQuestion(transfer({ money: below }), lookup, settings)).toBeNull();
    expect(transferQuestion(transfer(), lookup, settings)).not.toBeNull();
    const larger = { ...settings, transferCheckMinIdr: minor(25_000_001) };
    expect(transferQuestion(transfer(), lookup, larger)).toBeNull();
  });

  test("a payee category or an override settles the question", () => {
    expect(transferQuestion(transfer({ payeeKey: "JAMIE SAMPLE" }), lookup, settings)).toBeNull();
    expect(transferQuestion(transfer({ payeeKey: "MYBANK" }), lookup, settings)).toBeNull();
    expect(
      transferQuestion(transfer({ categoryOverrideId: "people" }), lookup, settings),
    ).toBeNull();
  });

  test("an override naming no category leaves the question open", () => {
    expect(transferQuestion(transfer({ categoryOverrideId: "gone" }), lookup, settings)).toBe(
      "toOwnAccount",
    );
  });

  test("only bank transfers qualify", () => {
    expect(transferQuestion(transfer({ bankTransfer: false }), lookup, settings)).toBeNull();
  });

  test("a foreign row never qualifies, even with a rupiah value", () => {
    const usd = { amount: minor(99_999_999), currency: "USD" };
    expect(transferQuestion(transfer({ money: usd }), lookup, settings)).toBeNull();
    const converted = {
      amount: minor(99_999_999),
      rate: "1",
      rateDate: "2026-01-01" as never,
      rateSource: "owner" as const,
    };
    expect(transferQuestion(transfer({ money: usd, idr: converted }), lookup, settings)).toBeNull();
  });

  test("a pending or deleted row never qualifies", () => {
    expect(
      transferQuestion(transfer({ status: "pending", pendingReason: "draft" }), lookup, settings),
    ).toBeNull();
    expect(transferQuestion(transfer({ deletedAt: 1 }), lookup, settings)).toBeNull();
  });
});

describe("transferChecks", () => {
  test("the first row to ask about is the latest qualifying row", () => {
    const rows = [
      transfer({ id: "old", occurredAt: 100 }),
      transfer({ id: "newest-but-settled", occurredAt: 400, payeeKey: "JAMIE SAMPLE" }),
      transfer({ id: "latest", occurredAt: 300, direction: "in" }),
      transfer({ id: "small", occurredAt: 350, money: { amount: minor(1), currency: "IDR" } }),
    ];
    const checks = transferChecks(rows, lookup, settings);
    expect(checks.count).toBe(2);
    expect(checks.first?.row.id).toBe("latest");
    expect(checks.first?.question).toBe("fromOwnAccount");
  });

  test("a tie in time picks the same row whatever the input order", () => {
    const rows = [transfer({ id: "a", occurredAt: 5 }), transfer({ id: "b", occurredAt: 5 })];
    expect(transferChecks(rows, lookup, settings).first?.row.id).toBe("b");
    expect(transferChecks([...rows].reverse(), lookup, settings).first?.row.id).toBe("b");
  });

  test("nothing qualifying returns none", () => {
    expect(transferChecks([], lookup, settings)).toEqual({ count: 0, first: null });
    expect(transferChecks([transfer({ bankTransfer: false })], lookup, settings)).toEqual({
      count: 0,
      first: null,
    });
  });

  test("a new category on the payee clears the question for every row", () => {
    const settled = lookupOf([category("people", "spending")], [["STRANGER", "people"]]);
    expect(transferChecks([transfer(), transfer({ id: "2" })], settled, settings).count).toBe(0);
  });
});
