import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { expect } from "vitest";
import { category, lookupOf, minor, row } from "./fixtures.ts";
import type { Settings as AllSettings, Transaction } from "./model.ts";
import { transferChecks, transferQuestion } from "./transfer.ts";

type Settings = Pick<AllSettings, "transferCheckMinIdr">;

const lookup = lookupOf(
  [category("people", "spending")],
  [
    ["KNOWN", "people"],
    ["STRANGER", null],
  ],
);

const qualifying = gen.record({
  amount: gen.int({ min: 1, max: 20 }),
  surplus: gen.int({ min: 0, max: 3 }),
  direction: gen.constantFrom("out", "in"),
  payee: gen.constantFrom("STRANGER", "NEW"),
  occurredAt: gen.int({ min: 0, max: 5 }),
  id: gen.constantFrom("a", "b", "c", "d"),
});

const build = (spec: {
  amount: number;
  direction: "out" | "in";
  payee: string;
  occurredAt: number;
  id: string;
}) =>
  row({
    id: spec.id,
    direction: spec.direction,
    payeeKey: spec.payee,
    occurredAt: spec.occurredAt,
    bankTransfer: true,
    money: { amount: minor(spec.amount), currency: "IDR" },
  });

const settingsFor = (amount: number, surplus: number): Settings => ({
  transferCheckMinIdr: minor(amount - surplus < 1 ? 1 : amount - surplus),
});

const breakers: Record<string, (entry: Transaction, settings: Settings) => Transaction> = {
  below: (entry, settings) => ({
    ...entry,
    money: { amount: minor(settings.transferCheckMinIdr - 1), currency: "IDR" },
  }),
  categorizedPayee: (entry) => ({ ...entry, payeeKey: "KNOWN" }),
  override: (entry) => ({ ...entry, categoryOverrideId: "people" }),
  notBankTransfer: (entry) => ({ ...entry, bankTransfer: false }),
  foreign: (entry) => ({ ...entry, money: { ...entry.money, currency: "USD" } }),
  pending: (entry) => ({ ...entry, status: "pending", pendingReason: "draft" }),
  deleted: (entry) => ({ ...entry, deletedAt: 1 }),
};

propTest(
  "transfer: a row below the minimum, with a category, not a bank transfer, or not IDR never qualifies",
  property(qualifying, gen.constantFrom(...Object.keys(breakers)), (spec, breaker) => {
    const settings = settingsFor(spec.amount, spec.surplus);
    const entry = build(spec);
    expect(transferQuestion(entry, lookup, settings)).not.toBeNull();
    expect(
      transferQuestion(breakers[breaker]!(entry, settings), lookup, settings),
      breaker,
    ).toBeNull();
  }),
);

propTest(
  "transfer: the question matches the direction",
  property(qualifying, (spec, cx) => {
    cx.collect(spec.direction);
    const question = transferQuestion(build(spec), lookup, settingsFor(spec.amount, spec.surplus));
    expect(question).toBe(spec.direction === "out" ? "toOwnAccount" : "fromOwnAccount");
  }),
);

propTest(
  "transfer: the first row to ask about is the latest qualifying row",
  property(
    gen.array(qualifying, { maxLength: 6 }),
    gen.int({ min: 1, max: 20 }),
    (specs, minimum, cx) => {
      const settings: Settings = { transferCheckMinIdr: minor(minimum) };
      const rows = specs.map((spec, index) => build({ ...spec, id: `r${index}` }));
      const expected = rows
        .filter((entry) => transferQuestion(entry, lookup, settings) !== null)
        .sort((a, b) => b.occurredAt - a.occurredAt || (a.id < b.id ? 1 : -1));
      cx.collect(expected.length === 0 ? "none" : "some");
      const checks = transferChecks(rows, lookup, settings);
      expect(checks.count).toBe(expected.length);
      expect(checks.first?.row).toEqual(expected[0] ?? undefined);
      expect(checks.first === null).toBe(expected.length === 0);
    },
  ).cover("some", 40),
);
