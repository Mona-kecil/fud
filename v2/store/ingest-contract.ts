// `record` and `settleFx` against a real Store. Every adapter passes it.
import { Effect } from "effect";
import { beforeEach, describe, expect, test } from "vitest";
import { dayStart } from "../core/calendar.ts";
import { makeStore } from "../core/commit.ts";
import { totals } from "../core/flow.ts";
import { answerDuplicate } from "../core/match.ts";
import { ChangeId, type ExtractedItem, type LocalDate, type Transaction } from "../core/model.ts";
import {
  Ai,
  AiUnreadable,
  Fx,
  Store,
  type Adapter,
  type CurrentOwner,
  type ExtractInput,
} from "../core/services.ts";
import { extract, type Email } from "../ingest/extract.ts";
import { frankfurterFx, type FxFetch } from "../ingest/fx.ts";
import { record } from "../ingest/record.ts";
import { settleFx } from "../ingest/settle.ts";
import { item, mail, reading, wib, written } from "../ingest/testing.ts";
import type { Reading } from "../ingest/plan.ts";
import { account, addCategory, client, lock, owner, run, setTx, type Harness } from "./testing.ts";

const bca = "alerts@bca.co.id";
const mandiri = "info@bankmandiri.co.id";
const merchant = "receipts@merchant.example.test";

const noon = wib("2026-06-10T12:00:00");
const minutes = (count: number) => noon + count * 60_000;

/** Frankfurter with a rate for each currency it is given. The rest are down, or `unserved`. */
export function rates(
  quoted: Record<string, string> = { USD: "16000", EUR: "17500" },
  unserved: ReadonlyArray<string> = [],
  refused: Readonly<Record<string, number>> = {},
) {
  const asked: string[] = [];
  const fetch: FxFetch = async (url) => {
    asked.push(url);
    const [, date, currency] = /v1\/([\d-]+)\?base=(\w+)/.exec(url)!;
    const rate = quoted[currency!];
    const status = refused[date!] ?? (rate === undefined ? (unserved.includes(currency!) ? 404 : 503) : 0);
    return status
      ? new Response("{}", { status })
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
  /** An email as it comes, through `extract` and then `record`. */
  const received = (email: Email, model: (input: ExtractInput) => void) => {
    const delivery = ++deliveries;
    return run(
      "alice",
      provided(
        extract(email, []).pipe(
          Effect.provideService(Ai, {
            extract: (input) => {
              model(input);
              return Effect.succeed(copied(input));
            },
          }),
          Effect.flatMap((read) =>
            record(
              {
                source: mail(`message-${delivery}`, email.from, email.receivedAt),
                reading: read,
                ids: { source: `s${delivery}`, transaction: (index) => `t${delivery}-${index}` },
              },
              "g",
            ),
          ),
        ),
      ),
      noon,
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
    received,
    record: (delivery: Deliver, connection?: string, now = noon) =>
      run("alice", recorded(delivery, connection), now),
    failure: (delivery: Deliver, connection?: string) =>
      run("alice", Effect.flip(recorded(delivery, connection)), noon),
    settle: (lookups?: number) => run("alice", provided(settleFx(lookups)), noon),
    settleAt: (now: number) => run("alice", provided(settleFx()), now),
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

/** A model that copies what stands beside each label of the prompt, tags and all. */
function copied(input: ExtractInput) {
  const beside = (...labels: ReadonlyArray<string>) =>
    labels
      .map((label) => new RegExp(`(?:^|\\n)${label}[\\s|]*:\\s*([^\\n|]+)`).exec(input.text)?.[1])
      .find((value) => value !== undefined)
      ?.trim() ?? null;
  return {
    model: "gemini@fiction" as const,
    promptVersion: "test",
    extractedAt: 1,
    items: [
      item({
        name: beside("Penerima", "Merchant"),
        amountText: beside("Nominal", "Total paid") ?? "",
        feeText: beside("Biaya Admin"),
        dateText: beside("Tanggal", "Date"),
        timeText: beside("Jam", "Time"),
        accountText: beside("Dari Rekening"),
        referenceText: beside("No\\. Referensi", "Order reference"),
      }),
    ],
  };
}

const alert = (lines: ReadonlyArray<readonly [string, string]>): Email => ({
  from: `Bank Rekaan <${bca}>`,
  subject: "Transaksi berhasil",
  receivedAt: noon,
  html: `<html><body><p>Halo,</p><table>${lines
    .map(([label, value]) => `<tr><td>${label}</td><td>: ${value}</td></tr>`)
    .join("")}</table></body></html>`,
});

const receiptText = (lines: ReadonlyArray<string>): Email => ({
  from: `Toko Rekaan <${merchant}>`,
  subject: "Your receipt",
  receivedAt: minutes(2),
  text: ["Thank you for your order.", ...lines].join("\n"),
});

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
      expect(reads()).toBe(3);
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

      test("one mail asks for one rate at most, and cron prices the rest", async () => {
        const market = rates();
        const up = ingestion(harness, market);
        const items = [10, 9, 8, 7].map((date) => paid({ amountText: "USD 1.00" }, day(date)));
        await up.record({ from: merchant, items });
        expect(market.asked).toHaveLength(1);
        expect(statuses(await up.rows()).sort()).toEqual([
          "pending fx",
          "pending fx",
          "pending fx",
          "posted",
        ]);
        expect(await up.settle()).toEqual({ settled: 3, waiting: 0 });
      });

      test("a row the Owner turned into rupiah posts without a rate", async () => {
        await ingestion(harness, rates({})).record({ from: merchant, items: [paid(dollars)] });
        const [waiting] = await app.rows();
        const money = { amount: 15_000_000, currency: "IDR" };
        await app.alice.commit([setTx(waiting!.id, { money: money as never })]);
        const market = rates();
        expect(await ingestion(harness, market).settle()).toEqual({ settled: 1, waiting: 0 });
        expect(await app.rows()).toMatchObject([{ status: "posted", money, idr: null }]);
        expect(market.asked).toHaveLength(0);
      });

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
        const { settled } = await up.settle(2);
        expect(market.asked).toHaveLength(2);
        expect(settled).toBeGreaterThan(0);
        expect((await up.settle(5)).waiting).toBe(2);
      });

      const asked = async (refused: number) => {
        await waiting(ingestion(harness, rates({})), [
          ["USD", 8],
          ["USD", 7],
        ]);
        const market = rates(undefined, [], { "2026-06-08": refused, "2026-06-07": refused });
        await ingestion(harness, market).settle();
        return market.asked.length;
      };

      test.each([429, 500, 503])("gives up on a currency over a %i", async (status) => {
        expect(await asked(status)).toBe(1);
      });

      test("passes over one date it refuses with a 400", async () => {
        expect(await asked(400)).toBe(2);
      });

      test("a rate the Owner typed survives settling while the row still waits", async () => {
        await ingestion(harness, rates({})).record({ from: merchant, items: [paid(dollars)] });
        const [waiting] = await app.rows();
        const typed = {
          amount: 15_000_000,
          rate: "15000",
          rateDate: "2026-06-10" as LocalDate,
          rateSource: "owner" as const,
        };
        await app.alice.commit([setTx(waiting!.id, { idr: typed as never })]);
        const market = rates();
        expect(await ingestion(harness, market).settle()).toEqual({ settled: 1, waiting: 0 });
        expect(await app.rows()).toMatchObject([{ status: "posted", idr: typed }]);
        expect(market.asked).toHaveLength(0);
      });

      // A recent 404 speaks of the currency. An old one speaks of the date.
      test("passes over an old date it does not find", async () => {
        const down = ingestion(harness, rates({}));
        for (const date of ["2026-04-08", "2026-04-07"]) {
          const at = wib(`${date}T12:00:00`);
          const items = [paid({ amountText: "USD 1.00" }, at)];
          await down.record({ from: merchant, items, at }, "g");
        }
        const market = rates(undefined, [], { "2026-04-08": 404, "2026-04-07": 404 });
        await ingestion(harness, market).settle();
        // Yesterday is asked once, to tell the dates from the currency.
        expect(market.asked).toHaveLength(3);
      });

      test("a date it refuses holds back no other date of the currency", async () => {
        await waiting(ingestion(harness, rates({})), [
          ["USD", 8],
          ["USD", 7],
        ]);
        await ingestion(harness, rates(undefined, [], { "2026-06-08": 400 })).settle();
        // Oldest first: the row of the 7th is priced.
        expect(statuses(await app.rows())).toEqual(["posted", "pending fx"]);
      });

      test("dates that have not come use up no lookup", async () => {
        const down = ingestion(harness, rates({}));
        await waiting(down, [
          ["USD", 21],
          ["USD", 22],
          ["USD", 23],
          ["USD", 24],
          ["USD", 25],
          ["USD", 1],
        ]);
        const market = rates();
        expect(await ingestion(harness, market).settle()).toEqual({ settled: 1, waiting: 5 });
        expect(market.asked).toHaveLength(1);
      });

      test("rows whose dates are refused cannot keep a good row waiting", async () => {
        await waiting(ingestion(harness, rates({})), [
          ["VND", 9],
          ["VND", 8],
          ["VND", 7],
          ["VND", 6],
          ["VND", 5],
          ["USD", 1],
        ]);
        const dates = [9, 8, 7, 6, 5].map((date) => [`2026-06-0${date}`, 400] as const);
        const up = ingestion(harness, rates(undefined, [], Object.fromEntries(dates)));
        let settled = 0;
        for (let hour = 0; hour < 3; hour++)
          settled += (await up.settleAt(noon + hour * 3_600_000)).settled;
        expect(settled).toBe(1);
      });

      test("writes and reads nothing for the commit when nothing settles", async () => {
        let loads = 0;
        const counted: Adapter = {
          ...harness.adapter,
          load: (request) => (loads++, harness.adapter.load(request)),
        };
        await ingestion(harness, rates(), counted).settle();
        expect(loads).toBe(0);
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

    const oldYear = wib("2025-12-31T23:59:00");
    const newYear = wib("2026-01-01T00:01:00");

    test("a receipt whose match is in a locked year joins it, and moves no money", async () => {
      const dollars = { name: "Awan Rekaan", amountText: "USD 10.00" };
      await app.record({ from: merchant, items: [proven(dollars, oldYear)], at: oldYear });
      const [before] = await app.rows();
      await app.alice.commit([lock(2025)]);
      const bank = proven({ ...dollars, statedIdrText: "Rp 162.000", note: "Kopi" }, newYear);
      await app.record({ from: bca, items: [bank], at: newYear });
      const [only, ...rest] = await app.rows();
      expect(rest).toEqual([]);
      expect(only).toEqual({ ...before, alsoSourceIds: only!.alsoSourceIds });
      expect(only!.alsoSourceIds).toHaveLength(1);
    });

    // A ride and a tip of one fare under one code, one on each side of the lock.
    test("a locked row that took its alert leaves no room for another payment's", async () => {
      await app.record({ from: merchant, items: [proven({}, oldYear)], at: oldYear });
      await app.alice.commit([lock(2025)]);
      await app.record({ from: bca, items: [proven({}, newYear)], at: newYear });
      await app.alice.commit([lock(2025, null)]);
      await app.record({ from: bca, items: [proven({}, oldYear)], at: oldYear });
      expect(statuses(await app.rows())).toEqual(["posted", "pending duplicate"]);
    });

    test.each([
      // Proof would link to a locked row, so the bank's price has its fee here and asks.
      { kind: "locked", years: [2025], feeText: "IDR 2,500.00" },
      // Proof alone reaches a deleted row.
      { kind: "deleted", years: [], feeText: null },
    ])("the same payment as a $kind row moves the sources onto it", async ({ kind, years, feeText }) => {
      await app.record({ from: merchant, items: [proven({}, oldYear)], at: oldYear });
      const [first] = await app.rows();
      await app.alice.commit([kind === "locked" ? lock(2025) : setTx(first!.id, { deletedAt: 1 })]);
      const second = proven({ feeText, note: "Kopi" }, newYear);
      await app.record({ from: bca, items: [second], at: newYear });
      const waiting = (await app.rows()).find((row) => row.status === "pending")!;
      const candidates = await app.alice.transactions({ includeDeleted: true });
      const kept = candidates.find((row) => row.id === first!.id)!;
      await app.alice.commit(
        answerDuplicate(waiting, { sameAs: kept }, { now: 9, zone: "WIB", lockedYears: years }),
      );
      const after = await app.alice.transactions({ includeDeleted: true });
      expect(after.find((row) => row.id === kept.id)).toEqual({
        ...kept,
        alsoSourceIds: [waiting.sourceId],
      });
      expect(after.find((row) => row.id === waiting.id)?.deletedAt).toBe(9);
    });

    test("a later source of a row the Owner deleted asks, and stays deleted", async () => {
      await app.record({ from: bca, items: [proven()] });
      const [first] = await app.rows();
      await app.alice.commit([setTx(first!.id, { deletedAt: 1 })]);
      await app.record({ from: merchant, items: [proven()] });
      expect(statuses(await app.rows())).toEqual(["pending duplicate"]);
      const [waiting] = await app.rows();
      const all = await app.alice.transactions({ includeDeleted: true });
      await app.answer(waiting!, { sameAs: all.find((row) => row.id === first!.id)! });
      expect(await app.rows()).toEqual([]);
      // The deleted row now holds the receipt too. An hour on, the shop's next receipt is
      // another payment, unless it prints the same code and sum.
      const next = proven({ referenceText: "INV-NEXT-1" }, minutes(61));
      await app.record({ from: merchant, items: [next] });
      await app.record({ from: merchant, items: [proven({}, minutes(62))] });
      expect(statuses(await app.rows())).toEqual(["posted", "pending duplicate"]);
    });

    test("equal money within the hour of a row the Owner deleted asks", async () => {
      await app.record({ from: bca, items: [paid()] });
      const [first] = await app.rows();
      await app.alice.commit([setTx(first!.id, { deletedAt: 1 })]);
      await app.record({ from: merchant, items: [paid({}, minutes(1))] });
      expect(statuses(await app.rows())).toEqual(["pending duplicate"]);
    });

    test("a receipt that states a date and no time asks about that day's payment", async () => {
      await app.record({ from: bca, items: [paid()] });
      const untimed = [item({ dateText: "2026-06-10" })];
      await app.record({ from: merchant, items: untimed, at: minutes(600) });
      expect(statuses(await app.rows())).toEqual(["posted", "pending duplicate"]);
    });

    test("an alert asks about a receipt of that day that states no time", async () => {
      await app.record({ from: merchant, items: [item({ dateText: "2026-06-10" })] });
      await app.record({ from: bca, items: [paid({}, minutes(600))] });
      expect(statuses(await app.rows()).sort()).toEqual(["pending duplicate", "posted"]);
    });

    test("a receipt dated the day before, as Apple's is, asks about this morning's charge", async () => {
      // Past a day from the stand-in time of the 9th, so only the rule for days can ask.
      const charge = wib("2026-06-10T13:00:00");
      await app.record({ from: bca, items: [paid({}, charge)], at: charge });
      const receipt = [item({ dateText: "2026-06-09" })];
      await app.record({ from: merchant, items: receipt, at: minutes(120) });
      expect(statuses(await app.rows()).sort()).toEqual(["pending duplicate", "posted"]);
    });

    test("two stated rupiah ask, and the answer keeps the larger", async () => {
      const dollars = { name: "Rekaan", amountText: "USD 10.00" };
      await app.record({
        from: merchant,
        items: [proven({ ...dollars, statedIdrText: "Rp 160.000" })],
      });
      await app.record({
        from: bca,
        items: [proven({ ...dollars, statedIdrText: "Rp 165.000" }, minutes(1))],
      });
      expect(statuses(await app.rows())).toEqual(["posted", "pending duplicate"]);
      const [receipt, alert] = await app.rows();
      await app.answer(alert!, { sameAs: receipt! });
      expect(await app.spent()).toBe(16_500_000);
    });

    test("the same payment as a row that still waits leaves one question, not two rows", async () => {
      await app.record({ from: bca, items: [paid()] });
      await app.record({ from: merchant, items: [paid({}, minutes(1))] });
      const bigger = paid({ amountText: "IDR 27,500.00" }, minutes(2));
      await app.record({ from: mandiri, items: [bigger] });
      const [, second, third] = await app.rows();
      expect(statuses([second!, third!])).toEqual(["pending duplicate", "pending duplicate"]);
      await app.answer(third!, { sameAs: second! });
      expect(statuses(await app.rows())).toEqual(["posted", "pending duplicate"]);
      expect(await app.spent()).toBe(2_500_000);
    });

    test("a resent mail whose note drifted asks", async () => {
      await app.record({ from: bca, items: [paid({ note: "Kopi" })] });
      await app.record({ from: bca, items: [paid({ itemText: "Kopi susu" })] });
      expect(statuses(await app.rows()).sort()).toEqual(["pending duplicate", "posted"]);
    });

    test.each([
      ["a foreign receipt", { name: "Rekaan", amountText: "USD 10.00" }],
      ["a receipt without the bank's fee", { name: "PT Rekaan", amountText: "IDR 157,000.00" }],
    ])("%s with no time asks about that day's charge", async (_, receipt) => {
      const charge = paid({ name: "REKAAN JAKARTA", amountText: "IDR 162,000.00" });
      await app.record({ from: bca, items: [charge] });
      const untimed = [item({ dateText: "2026-06-10", ...receipt })];
      await app.record({ from: merchant, items: untimed, at: minutes(360) });
      expect(statuses(await app.rows())).toEqual(["posted", "pending duplicate"]);
    });

    test("a fee folded into the bank's one figure asks", async () => {
      await app.record({ from: bca, items: [paid({ amountText: "IDR 27,500.00" })] });
      await app.record({ from: merchant, items: [paid({}, minutes(1))] });
      expect(statuses(await app.rows())).toEqual(["posted", "pending duplicate"]);
    });

    test("a receipt hours after the charge asks", async () => {
      await app.record({ from: bca, items: [paid()] });
      await app.record({ from: merchant, items: [paid({}, minutes(600))] });
      expect(statuses(await app.rows())).toEqual(["posted", "pending duplicate"]);
    });

    describe("from the email's own text", () => {
      const reference = "900012345678";
      const bank = (lines: ReadonlyArray<readonly [string, string]> = []) =>
        alert([
          ["Tanggal", "10 Jun 2026"],
          ["Jam", "12:00:05 WIB"],
          ["Penerima", "REKAAN JAKARTA"],
          ["Nominal", "IDR 25,000.00"],
          ...lines,
        ]);
      let prompts: string[];
      const receive = (email: Email) => app.received(email, ({ text }) => prompts.push(text));
      beforeEach(() => {
        prompts = [];
      });

      test("a long reference in the bank's mail and the shop's links them", async () => {
        await receive(bank([["No. Referensi", reference]]));
        await receive(
          receiptText([
            "Date: 10/06/2026",
            "Time: 12:01",
            "Merchant: Rekaan",
            "Total paid: Rp 25.000",
            `Order reference: ${reference}`,
          ]),
        );
        expect(prompts).toHaveLength(2);
        expect(prompts.join()).not.toContain(reference);
        expect(await app.rows()).toMatchObject([
          { status: "posted", reference, alsoSourceIds: [expect.any(String)] },
        ]);
        expect(await app.spent()).toBe(2_500_000);
      });

      test("a phone number as the party keeps its last four digits", async () => {
        await receive(
          alert([
            ["Tanggal", "10 Jun 2026"],
            ["Penerima", "0812-3456-7890"],
            ["Nominal", "IDR 25,000.00"],
          ]),
        );
        const [row] = await app.rows();
        expect(row).toMatchObject({ status: "posted", counterparty: "••••7890" });
        const source = await app.alice.go(app.alice.store.source(row!.sourceId));
        expect(JSON.stringify([row, source, prompts])).not.toContain("3456");
      });

      test("an account is found by its last four digits", async () => {
        await app.alice.commit([
          { op: "create", entity: "account", row: { ...account("main"), last4: "9012" } },
        ]);
        await receive(bank([["Dari Rekening", "1234 5678 9012"]]));
        const [row] = await app.rows();
        expect(row).toMatchObject({ status: "posted", accountId: "main" });
        const source = await app.alice.go(app.alice.store.source(row!.sourceId));
        expect(JSON.stringify([source, prompts])).not.toContain("5678");
      });

      test("a fee beside another printed total waits for the Owner", async () => {
        await receive(bank([["Biaya Admin", "IDR 2,500.00"], ["Total Bayar", "IDR 30,000.00"]]));
        expect(await app.rows()).toMatchObject([
          { status: "pending", pendingReason: "grounding" },
        ]);
        expect(await app.spent()).toBe(0);
      });

      test("the same fee under a total that adds up posts", async () => {
        await receive(bank([["Biaya Admin", "IDR 2,500.00"], ["Total Bayar", "IDR 27,500.00"]]));
        expect(await app.rows()).toMatchObject([{ status: "posted" }]);
        expect(await app.spent()).toBe(2_750_000);
      });
    });

    // A Grab tip repeats its ride's code and pickup time, and may match its fare.
    describe("a tip equal to its fare", () => {
      const receipt = (over: Parameters<typeof item>[0]) => ({
        from: merchant,
        items: [proven(over)],
      });
      const ride = receipt({ itemText: "Ride" });
      const tip = receipt({ itemText: "Tip" });
      const found = async () => statuses(await app.rows()).sort();
      const waiting = async () =>
        (await app.rows()).find((row) => row.pendingReason === "duplicate")!;
      const counted = async () => (await app.rows()).find((row) => row.status === "posted")!;

      test.each([
        ["the ride's receipt first", ride, tip],
        ["the tip's receipt first", tip, ride],
      ])("asks, with %s", async (_, first, second) => {
        await app.record(first);
        await app.record(second);
        expect(await found()).toEqual(["pending duplicate", "posted"]);
        expect(await app.spent()).toBe(sen);
      });

      test.each([
        ["the ride's receipt first", ride, tip],
        ["the tip's receipt first", tip, ride],
      ])("counts both after another payment, with %s", async (_, first, second) => {
        await app.record(first);
        await app.record(second);
        await app.answer(await waiting(), "another");
        expect(await found()).toEqual(["posted", "posted"]);
        expect(await app.spent()).toBe(2 * sen);
      });

      test.each([
        ["the ride's receipt first", ride, tip],
        ["the tip's receipt first", tip, ride],
      ])("keeps one row after same payment, with %s", async (_, first, second) => {
        await app.record(first);
        await app.record(second);
        await app.answer(await waiting(), { sameAs: await counted() });
        expect(await found()).toEqual(["posted"]);
        expect(await app.spent()).toBe(sen);
      });

      test.each([
        ["the same name", { itemText: "Ride" }],
        ["other case and spacing", { itemText: "  RIDE " }],
      ])("a receipt sent again under %s joins without a question", async (_, over) => {
        await app.record(ride);
        await app.record(receipt(over));
        expect(await app.rows()).toMatchObject([
          { status: "posted", alsoSourceIds: [expect.any(String)] },
        ]);
      });

      test.each([
        ["the name on one side only", { itemText: "Ride" }, {}],
        ["another note", { note: "Pagi" }, { note: "Malam" }],
      ])("asks about %s", async (_, first, second) => {
        await app.record(receipt(first));
        await app.record(receipt(second));
        expect(await found()).toEqual(["pending duplicate", "posted"]);
      });

      test("asks though the ride's row holds its alert too", async () => {
        await app.record({ from: bca, items: [proven()] });
        await app.record(ride);
        await app.record(tip);
        expect(await found()).toEqual(["pending duplicate", "posted"]);
        expect((await counted()).alsoSourceIds).toHaveLength(1);
      });

      test("leaves a locked ride alone, and its receipt sent again still joins it", async () => {
        await app.record(ride);
        await app.alice.commit([
          { op: "set", entity: "taxYear", year: 2026, set: { lockedAt: 9 } },
        ]);
        await app.record(tip);
        expect(await app.rows()).toMatchObject([{ status: "posted", alsoSourceIds: [] }]);
        await app.record(ride);
        expect((await app.rows())[0]!.alsoSourceIds).toHaveLength(1);
      });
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

      test("two payments whose mail is a perfect copy", async () => {
        await app.record({ from: bca, items: [paid()] });
        await app.record({ from: bca, items: [paid()] });
        expect(await app.spent()).toBe(sen);
      });

      test("a resent mail the model copies with another name, and no reference", async () => {
        await app.record({ from: bca, items: [paid({ name: "REKAAN" })] });
        await app.record({ from: bca, items: [paid({ name: "REKAAN JAKARTA" })] });
        expect(await app.spent()).toBe(2 * sen);
      });

      test("a source over a day late, with no reference", async () => {
        await app.record({ from: bca, items: [paid()] });
        await app.record({ from: merchant, items: [paid({}, minutes(24 * 60 + 1))] });
        expect(await app.spent()).toBe(2 * sen);
      });

      test("a fee folded into the bank's one figure, with no word shared", async () => {
        await app.record({ from: bca, items: [paid({ amountText: "IDR 27,500.00" })] });
        await app.record({ from: merchant, items: [paid({ name: "Khayalan" })] });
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

      test("a receipt with no time, dated two days from its alert", async () => {
        await app.record({ from: merchant, items: [item({ dateText: "2026-06-09" })] });
        await app.record({ from: bca, items: [paid({}, minutes(12 * 60 + 1))] });
        expect(await app.spent()).toBe(2 * sen);
      });

      test("a row the Owner moved past three days is not found by its alert", async () => {
        await app.record({ from: merchant, items: [proven()] });
        const [row] = await app.rows();
        await app.alice.commit([setTx(row!.id, { occurredAt: row!.occurredAt + 4 * 86_400_000 })]);
        await app.record({ from: bca, items: [proven()] });
        expect(await app.spent()).toBe(2 * sen);
      });

      test("a source without proof, after the Owner deleted its row, posts it again", async () => {
        await app.record({ from: bca, items: [paid()] });
        await app.alice.commit([setTx((await app.rows())[0]!.id, { deletedAt: 1 })]);
        await app.record({ from: merchant, items: [paid({}, minutes(61))] });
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
