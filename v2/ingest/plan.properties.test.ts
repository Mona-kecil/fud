import { gen, property } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { Result } from "effect";
import { expect } from "vitest";
import { defaultSettings, planCommit, type Edit, type StoredRow } from "../core/commit.ts";
import { category, row } from "../core/fixtures.ts";
import { Minor, type SourceRecord, type Transaction } from "../core/model.ts";
import { planRecord, type Ledger } from "./plan.ts";
import { item, mail, reading, wib, written } from "./testing.ts";

// 2025 is locked. The two edges sit either side of New Year, so a row and an item can too.
const days = {
  open: wib("2026-06-10T12:00:00"),
  opened: wib("2026-01-01T00:10:00"),
  closed: wib("2025-12-31T23:50:00"),
  old: wib("2025-06-10T12:00:00"),
};
const day = gen.constantFrom("open", "open", "open", "opened", "closed", "old");
const inLockedYear = (when: keyof typeof days) => when === "closed" || when === "old";

// Few values, weighted to collide, so an item often meets a row.
const whole = gen.constantFrom(100, 100, 100, 200);
const name = gen.constantFrom("Rekaan", "Rekaan", "Khayalan", "Fiksi", "Toko");
const reference = gen.constantFrom(null, "INV-000001", "INV-000001", "INV-000002", "530000000001");

const itemSpec = gen.record({
  /** The row this item reports again: it takes that row's money, day, name and reference. */
  echo: gen.constantFrom(null, null, 0, 1),
  amount: whole,
  currency: gen.constantFrom("IDR", "IDR", "IDR", "USD"),
  stated: gen.constantFrom(null, null, 100),
  day,
  junk: gen.constantFrom(null, null, null, null, "amount", "date", "name"),
  hidden: gen.constantFrom(false, false, false, true),
  name,
  reference,
  direction: gen.constantFrom("out", "out", "in"),
  category: gen.constantFrom(null, "food", "salary", "own", "none"),
  sure: gen.bool(),
});

const rowSpec = gen.record({
  amount: whole,
  currency: gen.constantFrom("IDR", "IDR", "IDR", "USD"),
  day: gen.constantFrom("open", "open", "open", "opened", "closed", "old"),
  name,
  reference,
  bank: gen.constantFrom(false, false, true),
  pending: gen.constantFrom(false, false, true),
});

const specs = gen.record({
  items: gen.array(itemSpec, { minLength: 1, maxLength: 4 }),
  rows: gen.array(rowSpec, { maxLength: 3 }),
});

type Specs = Parameters<Parameters<typeof specs.map>[0]>[0];

const money = (amount: number, currency: string) => ({
  amount: Minor.make(amount * 100),
  currency,
});

function echoed({ items, rows }: Specs): Specs["items"] {
  return items.map((spec) => {
    const of = spec.echo === null ? undefined : rows[spec.echo];
    if (!of) return spec;
    const { amount, currency, day: when, name: called, reference: quoted } = of;
    return { ...spec, amount, currency, day: when, name: called, reference: quoted };
  });
}

function world(spec: Specs) {
  const { rows } = spec;
  const items = echoed(spec);
  const stored: Transaction[] = rows.map((spec, index) => {
    // A locked year holds no pending row.
    const pending = spec.pending && !inLockedYear(spec.day);
    return row({
      id: `r${index}`,
      sourceId: `old-${index}`,
      occurredAt: days[spec.day],
      money: money(spec.amount, spec.currency),
      counterparty: spec.name,
      reference: spec.reference,
      status: pending ? "pending" : "posted",
      pendingReason: pending ? "duplicate" : null,
    });
  });
  const sources: SourceRecord[] = rows.map((spec, index) => ({
    id: `old-${index}`,
    source: mail(
      `old-${index}`,
      spec.bank ? "alerts@bca.co.id" : "receipts@merchant.test",
      days[spec.day],
    ),
    extraction: reading([item({ ...written(days[spec.day]), referenceText: spec.reference })])
      .extraction,
    createdAt: 0,
  }));

  const extracted = items.map((spec) =>
    item({
      ...written(days[spec.day]),
      ...(spec.junk === "date" ? { dateText: "kapan-kapan" } : {}),
      amountText: spec.junk === "amount" ? "banyak" : `${spec.currency} ${spec.amount}.00`,
      statedIdrText: spec.currency === "IDR" || spec.stated === null ? null : `Rp ${spec.stated}`,
      name: spec.junk === "name" ? null : spec.name,
      direction: spec.direction,
      referenceText: spec.reference,
      suggestedCategoryId: spec.category,
      categorySure: spec.sure,
    }),
  );
  const unprinted = items.flatMap((spec, index) =>
    spec.hidden ? [extracted[index]!.amountText] : [],
  );
  const categories = [
    category("food", "spending"),
    category("salary", "income"),
    category("own", "internal"),
  ];
  const ledger: Ledger = {
    basis: {
      head: 0,
      settings: defaultSettings,
      categories,
      accounts: [],
      taxYears: [{ year: 2025, lockedAt: 1 }],
    },
    nearby: {
      rows: stored,
      payees: [],
    },
    sources,
  };
  const input = {
    sourceId: "new",
    source: mail("new", "alerts@bankmandiri.co.id", days.open),
    reading: reading(extracted, unprinted),
    ledger,
    rates: new Map(),
    transactionId: (index: number) => `t${index}`,
    now: 5,
  };
  const before: StoredRow[] = [
    { entity: "taxYear", row: { year: 2025, lockedAt: 1 } },
    ...categories.map((entry) => ({ entity: "category" as const, row: entry })),
    ...sources.map((entry) => ({ entity: "source" as const, row: entry })),
    ...stored.map((entry) => ({ entity: "transaction" as const, row: entry })),
  ];
  return { input, before, stored, items };
}

const created = (edits: ReadonlyArray<Edit>) =>
  edits.flatMap((edit) => (edit.op === "create" && edit.entity === "transaction" ? [edit.row] : []));
const linked = (edits: ReadonlyArray<Edit>) =>
  edits.flatMap((edit) => (edit.op === "set" && edit.entity === "transaction" ? [edit.id] : []));

propTest(
  "plan: every item ends as a posted row, a pending row, a second source or an unrecorded one",
  property(specs, (spec, cx) => {
    const { input, before, stored, items } = world(spec);
    const edits = planRecord(input);
    expect(Result.isSuccess(planCommit(before, edits, 9)), "the store takes the edits").toBe(true);
    expect(edits[0]).toMatchObject({ op: "create", entity: "source" });

    const rows = new Map(created(edits).map((entry) => [entry.itemIndex, entry]));
    expect(rows.size, "one row to an item").toBe(created(edits).length);
    const links = linked(edits);
    expect(new Set(links).size, "one item to a row").toBe(links.length);

    const rowless: typeof items = [];
    let mustJoin = 0;
    items.forEach((entry, index) => {
      const made = rows.get(index);
      if (entry.junk !== null) return expect(made, "junk makes no row").toBeUndefined();
      if (!made) {
        rowless.push(entry);
        if (!inLockedYear(entry.day)) mustJoin++;
        return cx.collect("no row");
      }
      expect(inLockedYear(entry.day), "no row in a locked year").toBe(false);
      expect(made.money, "the money the mail states").toEqual(money(entry.amount, entry.currency));
      expect(made.status === "pending").toBe(made.pendingReason !== null);
      expect(made.pendingReason === "grounding").toBe(
        // Two items with one amount share its printed text, so hiding one hides both.
        items.some(
          (other) =>
            other.hidden &&
            other.junk !== "amount" &&
            other.amount === entry.amount &&
            other.currency === entry.currency,
        ),
      );
      cx.collect(made.pendingReason ?? "posted");
    });
    expect(links.length, "an open item with no row joined one").toBeGreaterThanOrEqual(mustJoin);
    expect(links.length).toBeLessThanOrEqual(rowless.length);
    for (const id of links) {
      cx.collect("link");
      const target = stored.find((entry) => entry.id === id)!;
      const fits = rowless.some((entry) =>
        target.money.currency === entry.currency
          ? target.money.amount === entry.amount * 100
          : target.money.currency === "IDR" && target.money.amount === (entry.stated ?? 0) * 100,
      );
      expect(fits, "joined a row with the item's money").toBe(true);
    }
  })
    .cover("posted", 10)
    .cover("grounding", 3)
    .cover("duplicate", 3)
    .cover("fx", 3)
    .cover("link", 3)
    .cover("no row", 10),
);

propTest(
  "plan: planning twice gives the same edits and leaves what was read alone",
  property(specs, (spec) => {
    const { input } = world(spec);
    const copy = structuredClone({ ...input, transactionId: null });
    const first = planRecord(input);
    expect(planRecord(input)).toEqual(first);
    expect({ ...input, transactionId: null }).toEqual(copy);
  }),
);
