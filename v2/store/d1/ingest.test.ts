import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import { Effect } from "effect";
import { afterAll, beforeAll, beforeEach, describe, expect, test } from "vitest";
import type { Adapter } from "../../core/services.ts";
import { item, written, wib } from "../../ingest/testing.ts";
import { ingestContract, ingestion, rates } from "../ingest-contract.ts";
import { addAccount, addCategory, client } from "../testing.ts";
import { makeD1 } from "./adapter.ts";
import { openD1 } from "./harness.ts";
import { makeD1Rates } from "./rates.ts";

let d1: Awaited<ReturnType<typeof openD1>>;
beforeAll(async () => {
  d1 = await openD1();
});
afterAll(() => d1.dispose());

ingestContract("d1", async () => {
  await d1.clear();
  return d1.harness;
});

/** Counts what D1 counts: one for each statement run, alone or in a batch. */
function counted(db: D1Database) {
  let statements = 0;
  type Wrapped = D1PreparedStatement & { readonly real: D1PreparedStatement };
  const wrap = (real: D1PreparedStatement): Wrapped =>
    ({
      real,
      bind: (...values: unknown[]) => wrap(real.bind(...values)),
      all: () => (statements++, real.all()),
      first: () => (statements++, real.first()),
      run: () => (statements++, real.run()),
    }) as unknown as Wrapped;
  return {
    db: {
      prepare: (sql: string) => wrap(db.prepare(sql)),
      batch: (list: Wrapped[]) => {
        statements += list.length;
        return db.batch(list.map((entry) => entry.real));
      },
    } as unknown as D1Database,
    take: () => {
      const taken = statements;
      statements = 0;
      return taken;
    },
  };
}

/** The free plan allows 50 statements to an invocation. One email takes half at most. */
const budget = 25;

describe("D1 statements for one recorded email", () => {
  beforeEach(() => d1.clear());

  const noon = wib("2026-06-10T12:00:00");
  const at = written(noon);

  /**
   * One email of two foreign items: one joins a row, one starts a row with a new payee,
   * category and account. `rivals` commits land just before the append.
   */
  async function worst(rivals: number) {
    await d1.harness.connectGmail("alice", "g");
    const alice = client(d1.harness.adapter);
    await alice.commit([
      addCategory("food"),
      addAccount("a"),
      { op: "set", entity: "account", id: "a", set: { last4: "1234" } },
    ]);
    await ingestion(d1.harness).record({
      from: "alerts@bca.co.id",
      items: [
        item({ ...at, name: "REKAAN", amountText: "IDR 160,000.00", referenceText: "INV-000009" }),
      ],
    });

    const counter = counted(d1.db);
    const real = makeD1(counter.db);
    let left = rivals;
    const raced: Adapter = {
      ...real,
      append: (write) =>
        (left-- > 0
          ? Effect.promise(() => alice.commit([addCategory(`rival${left}`)]))
          : Effect.void
        ).pipe(Effect.andThen(real.append(write))),
    };
    const app = ingestion(
      { ...d1.harness, rates: makeD1Rates(counter.db) },
      rates(),
      raced,
    );
    counter.take();
    await app.record({
      from: "receipts@merchant.example.test",
      items: [
        item({
          ...at,
          name: "Rekaan",
          amountText: "USD 10.00",
          statedIdrText: "Rp 160.000",
          referenceText: "INV-000009",
        }),
        item({
          ...at,
          name: "Khayalan",
          amountText: "EUR 5.00",
          accountText: "****1234",
          referenceText: "INV-000001",
          suggestedCategoryId: "food",
          categorySure: true,
        }),
      ],
    });
    const statements = counter.take();

    const rows = await alice.transactions({ includeDeleted: false });
    expect(rows).toHaveLength(2);
    expect(rows.find((row) => row.counterparty === "REKAAN")!.alsoSourceIds).toHaveLength(1);
    expect(rows.find((row) => row.counterparty === "Khayalan")).toMatchObject({
      status: "posted",
      accountId: "a",
      reference: "INV-000001",
    });
    return statements;
  }

  test("stays in budget when nothing else commits", async () => {
    const statements = await worst(0);
    console.log(`statements, no conflict: ${statements}`);
    expect(statements).toBeLessThanOrEqual(budget);
  });

  test("stays in budget with one conflict, at its costliest", async () => {
    const statements = await worst(1);
    console.log(`statements, one conflict: ${statements}`);
    expect(statements).toBeLessThanOrEqual(budget);
  });

  test("takes fewer for one rupiah item", async () => {
    await d1.harness.connectGmail("alice", "g");
    const counter = counted(d1.db);
    const app = ingestion(d1.harness, rates(), makeD1(counter.db));
    await app.record({ from: "alerts@bca.co.id", items: [item({ ...at })] });
    const statements = counter.take();
    console.log(`statements, one rupiah item: ${statements}`);
    expect(statements).toBeLessThanOrEqual(budget);
  });
});
