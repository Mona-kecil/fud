import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { describe, expect, test } from "vitest";
import type { Grounding } from "../../core/ground.ts";
import { Minor } from "../../core/model.ts";
import { evalSet, expectedFor, type ExpectedItem } from "./fixtures.ts";
import { gate, judge, type Entry } from "./score.ts";

const refund = evalSet.find((fixture) => fixture.name === "klikbca-refund")!;
const at = Date.parse("2025-09-03T08:09:00+07:00");
const want: ExpectedItem = {
  amountMinor: 3_300_000,
  currency: "IDR",
  direction: "in",
  counterparty: "Toko Awan",
  occurredAt: at,
  reference: "REF-1",
};

const read = (over: Partial<ExpectedItem> = {}, failed: Grounding["failed"] = []): Entry => {
  const read = { ...want, ...over };
  return {
    got: {
      item: {
        money: { amount: Minor.make(read.amountMinor), currency: read.currency },
        statedIdr: null,
        direction: read.direction,
        counterparty: read.counterparty!,
        party: { text: read.counterparty!, role: "merchant" },
        occurredAt: at,
        dateFromReceipt: false,
        reference: read.reference ?? null,
        bankTransfer: false,
        accountText: null,
        suggestedCategoryId: null,
        categorySure: false,
        itemText: null,
        note: null,
      },
      grounding: { failed, passed: failed.length === 0 },
    },
    unresolved: null,
    failed,
  };
};

const verdict = (entries: Entry[], expected: ExpectedItem[] = [want]) =>
  judge(refund, expected, entries, "Toko Awan", []);

describe("judge", () => {
  test("the item V1 read is a match", () => {
    expect(verdict([read()])).toEqual({ matched: true, notes: [], wrong: [] });
  });

  test("an item that fails grounding is no match, and posts nothing wrong", () => {
    expect(verdict([read({ direction: "out" }, ["amountText"])])).toMatchObject({
      matched: false,
      wrong: [],
    });
  });

  test.each([
    ["amount", { amountMinor: 100 }],
    ["currency", { currency: "USD" }],
    ["direction", { direction: "out" as const }],
  ])("a wrong %s that would post fails the run", (field, over) => {
    expect(verdict([read(over)])).toMatchObject({ matched: false, wrong: [`wrong ${field}`] });
  });

  test.each([[[]], [["amountText" as const]]])("an item too many fails the run, failing %j", (failed) => {
    expect(verdict([read(), read({}, failed)]).wrong).toEqual(["2 items where 1 is right"]);
    expect(verdict([read({}, failed)], []).wrong).toEqual(["1 items where 0 is right"]);
  });

  test("an item that cannot resolve is no match and not one too many", () => {
    const unresolved: Entry = { got: null, unresolved: 'total "0"', failed: [] };
    expect(verdict([unresolved])).toMatchObject({ matched: false, wrong: [] });
  });

  test("a made fixture wants the exact instant, the whole reference and the account's last four", () => {
    const exact: ExpectedItem = { ...want, account: "••••7890", exact: true };
    const got = read({ reference: "REF-1" });
    const item = { ...got.got!.item, accountText: "No. ••••7890" as string | null };
    const entry = (over: Partial<typeof item>): Entry => ({
      ...got,
      got: { ...got.got!, item: { ...item, ...over } },
    });
    expect(verdict([entry({})], [exact]).matched).toBe(true);
    expect(verdict([entry({ occurredAt: at + 60_000 })], [exact]).notes).toHaveLength(1);
    expect(verdict([entry({ reference: "1" })], [exact]).notes).toHaveLength(1);
    expect(verdict([entry({ accountText: "1234567890" })], [exact]).notes).toHaveLength(1);
    expect(verdict([entry({ accountText: null })], [exact]).notes).toHaveLength(1);
  });

  test("nothing where an item is due is no match", () => {
    expect(verdict([])).toMatchObject({ matched: false, wrong: [] });
  });
});

describe("gate", () => {
  const row = (name: string, matched: boolean, wrong: string[] = []) => ({
    name,
    half: "tune" as const,
    matched,
    wrong,
  });

  test("passes at the baseline with nothing wrong", () => {
    expect(gate([row("a", true), row("b", false)], { tune: 1, test: 0 }, ["tune"])).toEqual([]);
  });

  test("fails below the baseline", () => {
    expect(gate([row("a", false)], { tune: 1, test: 0 }, ["tune"])).toEqual([
      "tune: 0 matches, baseline 1",
    ]);
  });

  test("fails on anything wrong, however many match", () => {
    const rows = [row("a", true), row("b", false, ["wrong amount"])];
    expect(gate(rows, { tune: 0, test: 0 }, ["tune"])).toEqual(["b: wrong amount"]);
  });
});

test("every Grab receipt expects money out, the two V1 never read checked by hand", () => {
  const grab = evalSet.filter((fixture) => fixture.group === "grab");
  expect(grab).toHaveLength(9);
  for (const fixture of grab)
    expect(expectedFor(fixture), fixture.name).toMatchObject([{ direction: "out" }]);
  const money = (name: string) =>
    expectedFor(grab.find((fixture) => fixture.name === name)!)[0];
  expect(money("grab-food-id")).toMatchObject({ amountMinor: 8_095_000, currency: "IDR" });
  expect(money("grab-food-myr")).toMatchObject({ amountMinor: 4976, currency: "MYR" });
});

const change = gen.frequency([
  [4, gen.constant("none")],
  [3, gen.constantFrom("amount", "direction", "currency", "drop", "extra", "ungrounded")],
]);

propTest(
  "gate: a run passes only if every fixture kept its money, direction and count",
  property(gen.array(change, { minLength: 1, maxLength: 6 }), (changes, cx) => {
    const rows = changes.map((change, at) => {
      const entry = read(
        change === "amount"
          ? { amountMinor: 1 }
          : change === "direction"
            ? { direction: "out" }
            : change === "currency"
              ? { currency: "USD" }
              : {},
        change === "ungrounded" ? ["party"] : [],
      );
      const entries = change === "drop" ? [] : change === "extra" ? [entry, entry] : [entry];
      return { name: `${at}`, half: "tune" as const, ...verdict(entries) };
    });
    const intact = changes.every((change) => change === "none");
    cx.collect(intact ? "intact" : "broken");
    const failures = gate(rows, { tune: changes.length, test: 0 }, ["tune"]);
    expect(failures.length === 0, changes.join()).toBe(intact);
  }).cover("intact", 5),
);
