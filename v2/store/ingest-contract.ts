// `record` and `settleFx` against a real Store. Every adapter passes it.
import { Effect } from "effect";
import { beforeEach, describe, expect, test } from "vitest";
import { dayStart } from "../core/calendar.ts";
import { makeStore } from "../core/commit.ts";
import { totals } from "../core/flow.ts";
import { answerDuplicate } from "../core/match.ts";
import { ChangeId, type ExtractedItem, type LocalDate, type Transaction } from "../core/model.ts";
import {
  AiUnreadable,
  Fx,
  Store,
  type Adapter,
  type CurrentOwner,
} from "../core/services.ts";
import { frankfurterFx, type FxFetch } from "../ingest/fx.ts";
import { record } from "../ingest/record.ts";
import { settleFx } from "../ingest/settle.ts";
import { item, mail, reading, wib, written } from "../ingest/testing.ts";
import type { Reading } from "../ingest/plan.ts";
import { addCategory, client, lock, owner, run, setTx, type Harness } from "./testing.ts";

const bca = "alerts@bca.co.id";
const mandiri = "info@bankmandiri.co.id";
const merchant = "receipts@merchant.example.test";

const noon = wib("2026-06-10T12:00:00");
const minutes = (count: number) => noon + count * 60_000;

/** Frankfurter with a rate for each currency it is given. The rest are down, or `unserved`. */
export function rates(
  quoted: Record<string, string> = { USD: "16000", EUR: "17500" },
  unserved: ReadonlyArray<string> = [],
) {
  const asked: string[] = [];
  const fetch: FxFetch = async (url) => {
    asked.push(url);
    const [, date, currency] = /v1\/([\d-]+)\?base=(\w+)/.exec(url)!;
    const rate = quoted[currency!];
    return rate === undefined
      ? new Response("{}", { status: unserved.includes(currency!) ? 404 : 503 })
      : new Response(
          `{"amount":1.0,"base":"${currency}","date":"${date}","rates":{"IDR":${rate}}}`,
        );
  };
  return { asked, fetch, quoted };
}

export type Deliver = {
  readonly from: string;
  readonly items: ReadonlyArray<ExtractedItem> | AiUnreadable;
  readonly at?: number;
  readonly id?: string;
  readonly hidden?: ReadonlyArray<string>;
};

let deliveries = 0;

export function ingestion(harness: Harness, market = rates(), adapter: Adapter = harness.adapter) {
  const alice = client(harness.adapter);
  const provided = <A, E>(effect: Effect.Effect<A, E, Store | Fx | CurrentOwner>) =>
    effect.pipe(
      Effect.provideService(Store, makeStore(adapter)),
      Effect.provideService(Fx, frankfurterFx({ fetch: market.fetch, cache: harness.rates })),
    );
  const recorded = ({ from, items, at = noon, id, hidden }: Deliver, connection = "g") => {
    const delivery = ++deliveries;
    const message = id ?? `message-${delivery}`;
    const read: Reading = items instanceof AiUnreadable ? items : reading(items, hidden);
    return provided(
      record(
        {
          source: mail(message, from, at),
          reading: read,
          ids: {
            source: `s${delivery}`,
            transaction: (index) => `t${delivery}-${index}`,
          },
        },
        connection,
      ),
    );
  };
  const rows = async () =>
    (await alice.transactions({ includeDeleted: false }))
      .slice()
      .sort((a, b) => a.occurredAt - b.occurredAt || a.id.localeCompare(b.id));
  return {
    alice,
    market,
    rows,
    record: (delivery: Deliver, connection?: string, now = noon) =>
      run("alice", recorded(delivery, connection), now),
    failure: (delivery: Deliver, connection?: string) =>
      run("alice", Effect.flip(recorded(delivery, connection)), noon),
    settle: (lookups?: number) => run("alice", provided(settleFx(lookups)), noon),
    /** Spent, in sen, were every payee filed as spending. */
    spent: async () => {
      const found = await rows();
      const lookup = {
        categories: new Map([["any", { kind: "spending" as const }]]),
        payeeCategories: new Map(found.map((row) => [row.payeeKey, "any"])),
      };
      return totals(found, lookup).spent;
    },
    answer: (pending: Transaction, answer: Parameters<typeof answerDuplicate>[1]) =>
      alice.commit(answerDuplicate(pending, answer, { now: 9, zone: "WIB", lockedYears: [] }), owner),
  };
}

const paid = (over: Parameters<typeof item>[0] = {}, at = noon) =>
  item({ ...written(at), ...over });

/** An alert and a receipt of one payment: the reference is the proof. */
const proven = (over: Parameters<typeof item>[0] = {}, at = noon) =>
  paid({ referenceText: "INV-000001", ...over }, at);

const statuses = (rows: ReadonlyArray<Transaction>) =>
  rows.map((row) => `${row.status}${row.pendingReason ? ` ${row.pendingReason}` : ""}`);

export function ingestContract(name: string, make: () => Promise<Harness>) {
  describe(`Recording: ${name}`, () => {
    let harness: Harness;
    let app: ReturnType<typeof ingestion>;
    beforeEach(async () => {
      harness = await make();
      await harness.connectGmail("alice", "g");
      app = ingestion(harness);
    });

    test("an alert and a receipt become one row with two sources", async () => {
      await app.alice.commit([addCategory("food")]);
      await app.record({ from: bca, items: [proven({ name: "REKAAN JAKARTA" })] });
      expect(
        await app.record({
          from: merchant,
          items: [proven({ name: "Rekaan", itemText: "Kopi" }, minutes(4))],
        }),
      ).toBe("recorded");
      const [only, ...rest] = await app.rows();
      expect(rest).toEqual([]);
      expect(only).toMatchObject({ status: "posted", counterparty: "REKAAN JAKARTA", note: "Kopi" });
      expect(only!.alsoSourceIds).toHaveLength(1);
      expect(await app.alice.go(app.alice.store.sourcesById(only!.alsoSourceIds))).toHaveLength(1);
      expect(await app.spent()).toBe(2_500_000);
    });

    test("a mail that was recorded is success, and writes nothing", async () => {
      const delivery = { from: bca, id: "one", items: [paid()] };
      expect(await app.record(delivery)).toBe("recorded");
      expect(await app.record(delivery)).toBe("already");
      expect(await app.alice.log()).toHaveLength(1);
      expect(await app.rows()).toHaveLength(1);
    });

    test("an unreadable mail and a mail with no items leave a source and no row", async () => {
      await app.record({ from: bca, id: "a", items: new AiUnreadable({ reason: "refused" }) });
      await app.record({ from: bca, id: "b", items: [] });
      expect(await app.rows()).toEqual([]);
      expect(await app.alice.log()).toHaveLength(2);
      expect(await app.record({ from: bca, id: "a", items: [] })).toBe("already");
    });

    test("two sources recorded at once still make one row", async () => {
      let waiting = 2;
      let release = () => {};
      const both = new Promise<void>((resolve) => (release = resolve));
      // Both read before either commits, so one plan is stale.
      const held: Adapter = {
        ...harness.adapter,
        nearby: (query) =>
          harness.adapter.nearby(query).pipe(
            Effect.tap(() =>
              Effect.promise(() => {
                if (--waiting === 0) release();
                return both;
              }),
            ),
          ),
      };
      const together = ingestion(harness, rates(), held);
      await Promise.all([
        together.record({ from: bca, items: [proven({ name: "REKAAN" })] }),
        together.record({ from: merchant, items: [proven({ name: "Rekaan" })] }),
      ]);
      expect(await app.rows()).toHaveLength(1);
      expect((await app.rows())[0]!.alsoSourceIds).toHaveLength(1);
    });

    /** Commits something else between the read and the commit, `times` times. */
    const raced = (times: number) => {
      let left = times;
      let reads = 0;
      const adapter: Adapter = {
        ...harness.adapter,
        nearby: (query) => {
          reads++;
          return harness.adapter
            .nearby(query)
            .pipe(
              Effect.tap(() =>
                left-- > 0
                  ? Effect.promise(() => app.alice.commit([addCategory(`rival${reads}`)]))
                  : Effect.void,
              ),
            );
        },
      };
      return { adapter, reads: () => reads };
    };

    test("reads and plans again when the head moved, and asks for the rate once", async () => {
      const { adapter, reads } = raced(1);
      const market = rates();
      const slow = ingestion(harness, market, adapter);
      await slow.record({ from: bca, items: [paid({ amountText: "USD 10.00" })] });
      expect(reads()).toBe(2);
      expect(market.asked).toHaveLength(1);
      expect(await app.rows()).toMatchObject([{ status: "posted", idr: { amount: 16_000_000 } }]);
    });

    test("gives up with Conflict when the head never rests", async () => {
      const { adapter, reads } = raced(Number.POSITIVE_INFINITY);
      const slow = ingestion(harness, rates(), adapter);
      expect(await slow.failure({ from: bca, items: [paid()] })).toMatchObject({
        _tag: "Conflict",
      });
      expect(reads()).toBe(5);
      expect(await app.rows()).toEqual([]);
    });

    test("writes nothing once the connection is gone", async () => {
      await harness.disconnectGmail("alice");
      expect(await app.failure({ from: bca, items: [paid()] })).toMatchObject({
        _tag: "GuardFailed",
      });
      expect(await app.alice.log()).toEqual([]);
    });

    test("an undone link takes the source off and the mail stays known", async () => {
      await app.record({ from: bca, items: [proven()] });
      await app.record({ from: merchant, id: "receipt", items: [proven()] });
      await app.alice.undo(2);
      expect((await app.rows())[0]!.alsoSourceIds).toEqual([]);
      expect(await app.record({ from: merchant, id: "receipt", items: [proven()] })).toBe(
        "already",
      );
    });

    test("the Owner's answers make the total true", async () => {
      await app.record({ from: bca, items: [paid({ name: "REKAAN" })] });
      await app.record({ from: merchant, items: [paid({ name: "Khayalan" }, minutes(1))] });
      expect(statuses(await app.rows())).toEqual(["posted", "pending duplicate"]);
      expect(await app.spent()).toBe(2_500_000);
      const [first, waiting] = await app.rows();
      await app.answer(waiting!, { sameAs: first! });
      expect(await app.rows()).toMatchObject([{ id: first!.id, alsoSourceIds: [waiting!.sourceId] }]);
      await app.alice.undo(3);
      await app.answer((await app.rows())[1]!, "another");
      expect(statuses(await app.rows())).toEqual(["posted", "posted"]);
      expect(await app.spent()).toBe(5_000_000);
    });

    test("the next month's bill repeats a reference and still posts, matched by it", async () => {
      const bill = (at: number) => paid({ name: "REKAAN", referenceText: "530000001" }, at);
      const july = wib("2026-07-10T12:00:00");
      await app.record({ from: bca, items: [bill(noon)], at: noon });
      await app.record({ from: bca, items: [bill(july)], at: july });
      expect((await app.rows()).map((row) => [row.status, row.reference])).toEqual([
        ["posted", "530000001"],
        ["posted", "530000001"],
      ]);
      await app.record({
        from: merchant,
        items: [paid({ name: "Lain", referenceText: "530000001" }, july + 86_400_000)],
        at: july + 86_400_000,
      });
      const rows = await app.rows();
      expect(rows).toHaveLength(2);
      expect(rows[1]!.alsoSourceIds).toHaveLength(1);
    });

    describe("foreign money", () => {
      const dollars = { amountText: "USD 10.00", name: "Rekaan" };

      test("waits for a rate, then settles", async () => {
        const market = rates({});
        const down = ingestion(harness, market);
        await down.record({ from: merchant, items: [paid(dollars)] });
        expect(statuses(await app.rows())).toEqual(["pending fx"]);
        expect(await down.settle()).toEqual({ settled: 0, waiting: 1 });
        market.quoted["USD"] = "16000";
        expect(await down.settle()).toEqual({ settled: 1, waiting: 0 });
        expect(await app.rows()).toMatchObject([
          { status: "posted", idr: { amount: 16_000_000, rateSource: "frankfurter" } },
        ]);
      });

      const day = (date: number) => wib(`2026-06-${String(date).padStart(2, "0")}T12:00:00`);
      const waiting = async (app: ReturnType<typeof ingestion>, list: [string, number][]) => {
        for (const [currency, date] of list)
          await app.record(
            {
              from: merchant,
              items: [paid({ amountText: `${currency} 1.00` }, day(date))],
              at: day(date),
            },
            "g",
          );
      };

      test("asks for a bounded number of rates, and one dead currency blocks none", async () => {
        await waiting(ingestion(harness, rates({})), [
          ["TWD", 9],
          ["TWD", 8],
          ["USD", 3],
          ["USD", 2],
          ["EUR", 1],
        ]);
        const market = rates();
        const up = ingestion(harness, market);
        expect(await up.settle(2)).toEqual({ settled: 1, waiting: 4 });
        expect(market.asked).toHaveLength(2);
        expect(await up.settle(5)).toEqual({ settled: 2, waiting: 2 });
      });

      test("asks once about a currency nobody serves, and it uses up no call", async () => {
        const market = rates(undefined, ["TWD"]);
        const app = ingestion(harness, market);
        await waiting(app, [
          ["TWD", 8],
          ["TWD", 7],
        ]);
        expect(market.asked).toHaveLength(1);
        await waiting(ingestion(harness, rates({})), [["USD", 1]]);
        expect(await app.settle(1)).toEqual({ settled: 1, waiting: 2 });
        expect(market.asked).toHaveLength(2);
      });

      test.each([
        ["the rupiah alert first", ["bca", "merchant"]],
        ["the dollar receipt first", ["merchant", "bca"]],
      ] as const)("a shared code joins them, %s", async (_, order) => {
        const mails = {
          bca: { from: bca, items: [proven({ name: "REKAAN", amountText: "IDR 162,000.00" })] },
          merchant: {
            from: merchant,
            items: [proven({ ...dollars, statedIdrText: "Rp 162.000" })],
          },
        };
        for (const who of order) await app.record(mails[who]);
        expect(await app.rows()).toHaveLength(1);
        expect(await app.spent()).toBe(16_200_000);
      });

      test("without a code they ask, and the answer keeps the larger by default", async () => {
        await app.record({ from: bca, items: [paid({ amountText: "IDR 162,000.00" })] });
        await app.record({ from: merchant, items: [paid(dollars)] });
        expect(statuses(await app.rows())).toEqual(["posted", "pending duplicate"]);
        const [alert, receipt] = await app.rows();
        await app.answer(receipt!, { sameAs: alert! });
        expect(await app.spent()).toBe(16_200_000);
      });

      test("the rupiah a later source states beats the market", async () => {
        const stated = { ...dollars, statedIdrText: "Rp 162.000" };
        await app.record({ from: merchant, items: [proven(dollars)] });
        expect(await app.spent()).toBe(16_000_000);
        await app.record({ from: bca, items: [proven(stated)] });
        expect(await app.rows()).toMatchObject([
          { idr: { amount: 16_200_000, rateSource: "statement" } },
        ]);
        expect(await app.spent()).toBe(16_200_000);
      });

      test("a rate the Owner typed survives settling", async () => {
        const down = ingestion(harness, rates({}));
        await down.record({ from: merchant, items: [paid(dollars)] });
        const [waiting] = await app.rows();
        const typed = {
          amount: 15_000_000,
          rate: "15000",
          rateDate: "2026-06-10" as LocalDate,
          rateSource: "owner" as const,
        };
        await app.alice.commit([
          setTx(waiting!.id, { status: "posted", pendingReason: null, idr: typed as never }),
        ]);
        expect(await app.settle()).toEqual({ settled: 0, waiting: 0 });
        expect((await app.rows())[0]!.idr).toEqual(typed);
      });
    });

    test("a payment dated in a locked year leaves its source unrecorded", async () => {
      await app.alice.commit([lock(2025)]);
      const old = dayStart("2025-06-10" as LocalDate, "WIB");
      expect(await app.record({ from: bca, id: "old", items: [paid({}, old)] })).toBe("recorded");
      expect(await app.rows()).toEqual([]);
      expect(await app.alice.go(app.alice.store.basis())).toMatchObject({ head: 2 });
    });

    const sen = 2_500_000;

    test("two banks and one amount within the hour ask", async () => {
      await app.record({ from: bca, items: [paid()] });
      await app.record({ from: mandiri, items: [paid({}, minutes(30))] });
      expect(statuses(await app.rows())).toEqual(["posted", "pending duplicate"]);
    });

    test("a fee only the bank prints asks, and the answer keeps the fee", async () => {
      await app.record({ from: merchant, items: [proven()] });
      await app.record({ from: bca, items: [proven({ feeText: "IDR 2,500.00" })] });
      expect(statuses(await app.rows())).toEqual(["posted", "pending duplicate"]);
      const [receipt, alert] = await app.rows();
      await app.answer(alert!, { sameAs: receipt! });
      expect(await app.rows()).toMatchObject([
        { id: alert!.id, status: "posted", alsoSourceIds: [receipt!.sourceId] },
      ]);
      expect(await app.spent()).toBe(sen + 250_000);
    });

    test("two rides of one fare with one receipt missing ask, and link nothing", async () => {
      await app.record({ from: bca, items: [paid({ name: "GOJ* A-7X000001" })] });
      await app.record({
        from: merchant,
        items: [paid({ name: "Rekaan", referenceText: "A-7X000002" }, minutes(30))],
      });
      expect(statuses(await app.rows())).toEqual(["posted", "pending duplicate"]);
    });

    test("a refund repeats the purchase's reference and stands on its own", async () => {
      await app.record({ from: bca, items: [proven()] });
      await app.record({ from: merchant, items: [proven({ direction: "in" })] });
      expect((await app.rows()).map((row) => [row.direction, row.status])).toEqual(
        expect.arrayContaining([
          ["out", "posted"],
          ["in", "posted"],
        ]),
      );
    });

    test("a receipt whose match is in a locked year asks, and only its row goes", async () => {
      const oldYear = wib("2025-12-31T23:59:00");
      const newYear = wib("2026-01-01T00:01:00");
      await app.record({ from: bca, items: [proven({}, oldYear)], at: oldYear });
      await app.alice.commit([lock(2025)]);
      await app.record({ from: merchant, items: [proven({}, newYear)], at: newYear });
      const [first, waiting] = await app.rows();
      expect(statuses([first!, waiting!])).toEqual(["posted", "pending duplicate"]);
      await app.alice.commit(
        answerDuplicate(waiting!, { sameAs: first! }, { now: 9, zone: "WIB", lockedYears: [2025] }),
      );
      expect(await app.rows()).toEqual([first]);
    });

    // Where the table of "Same payment, two sources" still loses money or counts it twice.
    // Each test pins the smallest case. The model test leaves these worlds out.
    describe("corners the table allows", () => {
      test("two payments share a reference and an amount, and a mail of each is lost", async () => {
        // Two top-ups of one meter. The first lost its bank alert, the second its receipt.
        await app.record({ from: merchant, items: [proven()] });
        await app.record({ from: bca, items: [proven({}, noon + 86_400_000)] });
        expect(await app.spent()).toBe(sen);
      });

      // The answer deletes the pending row, and the locked one never learns of the alert.
      test("a locked row takes no source, so another payment can claim it", async () => {
        const oldYear = wib("2025-12-31T23:58:00");
        const newYear = wib("2026-01-01T00:00:00");
        // A ride and a tip of one fare under one code. The tip's receipt and alert, then the ride's.
        await app.record({ from: merchant, items: [proven({}, oldYear)], at: oldYear });
        await app.alice.commit([lock(2025)]);
        await app.record({ from: bca, items: [proven({}, newYear)], at: newYear });
        const [kept, waiting] = await app.rows();
        await app.alice.commit(
          answerDuplicate(waiting!, { sameAs: kept! }, { now: 9, zone: "WIB", lockedYears: [2025] }),
        );
        await app.alice.commit([lock(2025, null)]);
        await app.record({ from: bca, items: [proven({}, oldYear)], at: oldYear });
        expect(await app.spent()).toBe(sen);
      });

      test("two payments whose mail is a perfect copy", async () => {
        await app.record({ from: bca, items: [paid()] });
        await app.record({ from: bca, items: [paid()] });
        expect(await app.spent()).toBe(sen);
      });

      test("a resent mail the model copies differently, with no reference", async () => {
        await app.record({ from: bca, items: [paid({ note: "Kopi" })] });
        await app.record({ from: bca, items: [paid()] });
        expect(await app.spent()).toBe(2 * sen);
      });

      test("a source over an hour late, with no reference", async () => {
        await app.record({ from: bca, items: [paid()] });
        await app.record({ from: merchant, items: [paid({}, minutes(61))] });
        expect(await app.spent()).toBe(2 * sen);
      });

      test("a receipt that states a date and no time, read hours later", async () => {
        await app.record({ from: bca, items: [paid()] });
        await app.record({
          from: merchant,
          items: [item({ dateText: "2026-06-10" })],
          at: minutes(600),
        });
        expect(statuses(await app.rows())).toEqual(["posted", "posted"]);
      });

      test("a fee folded into the bank's one figure, with no reference", async () => {
        await app.record({ from: bca, items: [paid({ amountText: "IDR 27,500.00" })] });
        await app.record({ from: merchant, items: [paid()] });
        expect(await app.spent()).toBe(2 * sen + 250_000);
      });

      test("a foreign receipt and a rupiah alert with no figure, code or word shared", async () => {
        await app.record({ from: bca, items: [paid({ name: "AWAN", amountText: "IDR 160,000" })] });
        await app.record({
          from: merchant,
          items: [paid({ name: "Khayalan", amountText: "USD 10.00" })],
        });
        expect(await app.spent()).toBe(32_000_000);
      });

      test("a later source of a row the Owner deleted posts it again", async () => {
        await app.record({ from: bca, items: [proven()] });
        await app.alice.commit([setTx((await app.rows())[0]!.id, { deletedAt: 1 })]);
        await app.record({ from: merchant, items: [proven()] });
        expect(await app.spent()).toBe(sen);
      });
    });

    test("undo of an ingest refuses once a later source joined", async () => {
      await app.record({ from: bca, items: [proven()] });
      await app.record({ from: merchant, items: [proven()] });
      expect(await app.alice.go(Effect.flip(app.alice.store.undo(owner, ChangeId.make(1))))).toMatchObject({
        _tag: "Conflict",
      });
    });
  });
}
