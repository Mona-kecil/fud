import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { expect } from "vitest";
import { category, lookupOf, minor, row } from "./fixtures.ts";
import { kindOf, netSpent, totals, type CategoryLookup, type Totals } from "./flow.ts";
import type { CategoryKind, Transaction } from "./model.ts";

const payees = ["A", "B", "C", "D"] as const;
const ids = ["c1", "c2", "c3"] as const;
const kinds: ReadonlyArray<CategoryKind> = ["spending", "income", "internal"];

const rowGen = gen
  .record({
    direction: gen.constantFrom("out", "in"),
    amount: gen.int({ min: 1, max: 20 }),
    currency: gen.constantFrom("IDR", "IDR", "IDR", "USD"),
    idrAmount: gen.option(gen.int({ min: 1, max: 20 })),
    status: gen.constantFrom("posted", "posted", "posted", "pending"),
    deleted: gen.constantFrom(false, false, false, true),
    payee: gen.constantFrom(...payees),
    override: gen.constantFrom(null, null, null, ...ids, "gone"),
  })
  .map((spec): Transaction =>
    row({
      direction: spec.direction,
      money: { amount: minor(spec.amount), currency: spec.currency },
      idr:
        spec.idrAmount === null
          ? null
          : {
              amount: minor(spec.idrAmount),
              rate: "1",
              rateDate: "2026-01-01" as never,
              rateSource: "owner",
            },
      status: spec.status,
      pendingReason: spec.status === "pending" ? "draft" : null,
      deletedAt: spec.deleted ? 1 : null,
      payeeKey: spec.payee,
      categoryOverrideId: spec.override,
    }),
  );

const rows = gen.array(rowGen, { minLength: 1, maxLength: 12 });

const world = gen.record({
  kinds: gen.tuple(...ids.map(() => gen.constantFrom(...kinds))),
  payeeCategory: gen.tuple(...payees.map(() => gen.constantFrom(null, ...ids))),
});

const lookupFor = (
  input: { kinds: ReadonlyArray<CategoryKind>; payeeCategory: ReadonlyArray<string | null> },
  override?: { id: string; kind: CategoryKind },
): CategoryLookup =>
  lookupOf(
    ids.map((id, index) => category(id, override?.id === id ? override.kind : input.kinds[index]!)),
    payees.map((payee, index) => [payee, input.payeeCategory[index] ?? null] as const),
  );

const withoutInternal = ({ internal: _internal, ...rest }: Totals) => rest;
const counted = (t: Totals) => t.spent + t.refunds + t.income + t.incomeReversals;
const everything = (t: Totals) =>
  counted(t) + t.internal + t.uncategorized.out + t.uncategorized.in;

propTest(
  "flow: net is income less reversals less net spent",
  property(rows, world, (list, input, cx) => {
    const result = totals(list, lookupFor(input));
    cx.collect(counted(result) > 0 ? "has flow" : "empty");
    expect(result.net).toBe(
      result.income - result.incomeReversals - (result.spent - result.refunds),
    );
    expect(netSpent(result)).toBe(result.spent - result.refunds);
  }).cover("has flow", 40),
);

propTest(
  "flow: internal rows never change a total",
  property(rows, world, (list, input) => {
    const lookup = lookupFor(input);
    const outside = list.filter((entry) => kindOf(entry, lookup) !== "internal");
    expect(withoutInternal(totals(list, lookup))).toEqual(withoutInternal(totals(outside, lookup)));
  }),
);

propTest(
  "flow: moving a category between spending and income conserves counted rupiah",
  property(rows, world, gen.int({ min: 0, max: 2 }), (list, input, which, cx) => {
    const id = ids[which]!;
    const index = which;
    const before = input.kinds[index]!;
    cx.assume(before !== "internal");
    const after: CategoryKind = before === "spending" ? "income" : "spending";
    const first = totals(list, lookupFor(input));
    const second = totals(list, lookupFor(input, { id, kind: after }));
    cx.collect(counted(first) === 0 ? "nothing counted" : "counted");
    expect(counted(second)).toBe(counted(first));
    expect(second.internal).toBe(first.internal);
    expect(second.uncategorized).toEqual(first.uncategorized);
  }).cover("counted", 40),
);

propTest(
  "flow: changing any category's kind never creates or loses rupiah",
  property(
    rows,
    world,
    gen.int({ min: 0, max: 2 }),
    gen.constantFrom(...kinds),
    (list, input, which, kind) => {
      const first = totals(list, lookupFor(input));
      const second = totals(list, lookupFor(input, { id: ids[which]!, kind }));
      expect(everything(second)).toBe(everything(first));
    },
  ),
);

propTest(
  "flow: pending and deleted rows never change a total",
  property(rows, world, (list, input) => {
    const lookup = lookupFor(input);
    const live = list.filter((entry) => entry.status === "posted" && entry.deletedAt === null);
    expect(totals(list, lookup)).toEqual(totals(live, lookup));
  }),
);

propTest(
  "flow: a foreign row with no rupiah value never changes a total",
  property(rows, world, (list, input) => {
    const lookup = lookupFor(input);
    const known = list.filter((entry) => entry.money.currency === "IDR" || entry.idr !== null);
    expect(totals(list, lookup)).toEqual(totals(known, lookup));
  }),
);

propTest(
  "flow: totals do not depend on row order",
  property(rows, world, (list, input) => {
    const lookup = lookupFor(input);
    expect(totals([...list].reverse(), lookup)).toEqual(totals(list, lookup));
  }),
);
