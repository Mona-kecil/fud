// What every `Mailboxes` adapter does.
import { Effect } from "effect";
import { beforeEach, describe, expect, test } from "vitest";
import { row } from "../core/fixtures.ts";
import { dueAfterMs, leaseMs, retryWaits, type Lease, type RunPlan } from "../core/mailboxes.ts";
import type { CurrentOwner } from "../core/services.ts";
import { addSource, client, gmail, run, setTx, type MailHarness } from "./testing.ts";

const consentFrom = 1_000_000;
const t0 = 100 * dueAfterMs;

export const connection = (connectionId: string) => ({
  connectionId,
  emailAddress: "kotak@contoh.test",
  consentFrom,
  tokens: "sealed",
});

export const plan = (over: Partial<RunPlan> = {}): RunPlan => ({
  id: "run-1",
  from: consentFrom,
  through: t0,
  senders: [{ kind: "domain", domain: "bank.test" }],
  ...over,
});

export function mailboxesContract(name: string, make: () => Promise<MailHarness>) {
  describe(`Mailboxes contract: ${name}`, () => {
    let harness: MailHarness;
    let now = t0;
    const as = <A, E>(owner: string, effect: Effect.Effect<A, E, CurrentOwner>) =>
      run(owner, effect, now);
    const go = <A, E>(effect: Effect.Effect<A, E, CurrentOwner>) => as("alice", effect);
    const box = () => harness.mailboxes;
    const found = () => go(box().find());
    const claim = async (id = "c1") => {
      const claimed = await go(box().claim(id));
      if (!claimed) throw new Error("expected a claim");
      return claimed.lease;
    };

    beforeEach(async () => {
      harness = await make();
      now = t0;
      await harness.connectMailbox("alice", connection("c1"));
    });

    test("finds a new connection with nothing read", async () => {
      expect(await found()).toEqual({
        ...connection("c1"),
        syncedThrough: consentFrom,
        lastImportedAt: null,
        lastError: null,
        lookedBackAt: 0,
        readSenders: [],
        run: null,
        current: null,
        retryAt: 0,
      });
      expect(await as("bob", box().find())).toBeNull();
    });

    const inbox = connection("c1").emailAddress;
    const dealt = async (lease: Lease, ids: ReadonlyArray<string>) =>
      [...(await go(box().dealt(lease, inbox, ids)))].sort();
    /** Everything a job can change. */
    const kept = async () => [
      await found(),
      await go(box().setAsides()),
      await go(box().refusals()),
    ];

    /** Every write, against one lease. */
    const writes = (lease: Lease) => ({
      held: box().held(lease),
      begin: box().begin(lease, plan({ id: "other" })),
      renewTokens: box().renewTokens(lease, "stolen"),
      countTry: box().countTry(lease, "m", 3, 9),
      pass: box().pass(lease, "m"),
      refuse: box().refuse(lease, "m", "bank.test"),
      setAside: box().setAside(lease, "m", "model"),
      reschedule: box().reschedule(lease, "kept", 5, null),
      forget: box().forget(lease, "kept"),
      recorded: box().recorded(lease),
      turnPage: box().turnPage(lease, "p"),
      finish: box().finish(lease, true),
      fail: box().fail(lease, "reconnect"),
    });

    const writesNothing = async (lease: Lease, owner = "alice") => {
      const before = await kept();
      for (const [method, write] of Object.entries(writes(lease)))
        expect([method, await as(owner, write as Effect.Effect<boolean, never, CurrentOwner>)]).toEqual(
          [method, false],
        );
      expect(await kept()).toEqual(before);
    };

    test("one job at a time, and the one that lost the lease writes nothing", async () => {
      const first = await claim();
      expect(await go(box().claim("c1"))).toBeNull();
      now += leaseMs - 1;
      expect(await go(box().claim("c1"))).toBeNull();
      now += 1;
      const second = await claim();
      expect(second.token).not.toBe(first.token);
      await go(box().setAside(second, "kept", "body"));
      await go(box().begin(await claim(), plan()));
      await writesNothing(first);
    });

    test("a lease of one connection or Owner does not write another", async () => {
      const lease = await claim();
      await go(box().begin(lease, plan()));
      await writesNothing(lease, "bob");
      await writesNothing({ ...lease, connectionId: "c2" });
    });

    test("nothing is written after disconnect or reconnect", async () => {
      const lease = await claim();
      await go(box().begin(lease, plan()));
      await harness.disconnectGmail("alice");
      await writesNothing(lease);
      await harness.connectMailbox("alice", connection("c2"));
      await writesNothing(lease);
      expect(await go(box().claim("c1"))).toBeNull();
      expect(await go(box().claim("c2"))).not.toBeNull();
    });

    test("keeps a run's place", async () => {
      const lease = await claim();
      expect(await go(box().held(lease))).toBe(true);
      await go(box().renewTokens(lease, "renewed"));
      await go(box().begin(lease, plan()));
      await go(box().countTry(lease, "m1", 2, t0 + 5));
      expect(await found()).toMatchObject({
        tokens: "renewed",
        run: { ...plan(), pageToken: null, pass: 1, found: false },
        current: { id: "m1", tries: 2 },
        retryAt: t0 + 5,
      });
      await go(box().recorded(lease));
      expect(await found()).toMatchObject({ run: { found: true }, current: null, retryAt: 0 });
      // The lease went with it.
      await writesNothing(lease);

      const next = await claim();
      await go(box().turnPage(next, "page-2"));
      expect(await found()).toMatchObject({ run: { pageToken: "page-2", pass: 1, found: true } });
      await go(box().turnPage(await claim(), null));
      expect(await found()).toMatchObject({ run: { pageToken: null, pass: 1, found: true } });
      await go(box().turnPage(await claim(), null, true));
      expect(await found()).toMatchObject({ run: { pageToken: null, pass: 2, found: false } });
    });

    test("is done with what has a source, was refused, passed or set aside", async () => {
      await go(box().begin(await claim(), plan()));
      now += leaseMs;
      for (const [id, domain] of [
        ["m1", "bank.co.id"],
        ["m3", "bank.co.id"],
        ["m4", "shop.test"],
      ] as const)
        await go(box().refuse(await claim(), id, domain));
      await go(box().pass(await claim(), "m2"));
      await go(box().setAside(await claim(), "m5", "model"));
      await client(harness.adapter, "alice").commit([
        addSource(gmail("s6", "m6", inbox)),
        addSource(gmail("s7", "m7", "other@example.test")),
      ]);

      const lease = await claim();
      const all = ["m1", "m2", "m3", "m4", "m5", "m6", "m7", '"q"', "$[0]"];
      expect(await dealt(lease, all)).toEqual(["m1", "m2", "m3", "m4", "m5", "m6"]);
      expect(await go(box().refusals())).toEqual({ "bank.co.id": 2, "shop.test": 1 });
      expect(await go(box().setAsides())).toEqual([
        { messageId: "m5", reason: "model", tries: 0, nextTryAt: now + retryWaits[0]!, at: now },
      ]);

      // A passed id is the one thing a run forgets when it ends.
      await go(box().finish(lease, false));
      now += dueAfterMs;
      expect(await dealt(await claim(), all)).toEqual(["m1", "m3", "m4", "m5", "m6"]);
    });

    test("a run that starts over keeps nothing of the old one", async () => {
      await go(box().begin(await claim(), plan()));
      now += leaseMs;
      await go(box().pass(await claim(), "m1"));
      await go(box().recorded(await claim()));
      await go(box().turnPage(await claim(), "page-2", true));
      const lease = await claim();
      await go(box().begin(lease, plan({ id: "run-2" })));
      expect((await found())!.run).toEqual({
        ...plan({ id: "run-2" }),
        pageToken: null,
        pass: 1,
        found: false,
      });
      expect(await dealt(lease, ["m1"])).toEqual([]);
      // What the old run passed gets the whole schedule.
      await go(box().setAside(lease, "m1", "headers"));
      expect(await go(box().setAsides())).toMatchObject([
        { messageId: "m1", tries: 0, nextTryAt: now + retryWaits[0]! },
      ]);
    });

    test("gives a set-aside email its turns, and a fresh schedule when asked", async () => {
      await go(box().setAside(await claim(), "m2", "model"));
      now += 1;
      await go(box().setAside(await claim(), "m1", "body"));
      const later = now + retryWaits[0]!;
      const due = async (by: number) => go(box().dueRetry(await claimAgain(), by));
      let lease: Lease | null = null;
      const claimAgain = async () => (lease ??= await claim());

      expect(await due(later - 2)).toBeNull();
      expect(await due(later)).toEqual({ messageId: "m2", tries: 0, nextTryAt: later - 1 });

      expect(await go(box().reschedule(await claimAgain(), "m2", 1, later + 10))).toBe(true);
      expect(await go(box().reschedule(await claimAgain(), "m9", 1, later))).toBe(false);
      expect(await due(later)).toEqual({ messageId: "m1", tries: 0, nextTryAt: later });
      // Failing again keeps the schedule and takes the newer reason.
      await go(box().setAside(await claimAgain(), "m2", "store"));
      lease = null;
      expect(await go(box().setAsides())).toMatchObject([
        { messageId: "m2", reason: "store", tries: 1, nextTryAt: later + 10 },
        { messageId: "m1", reason: "body", tries: 0, nextTryAt: later },
      ]);

      await go(box().reschedule(await claimAgain(), "m2", 5, null));
      expect(await due(later + 100 * retryWaits.at(-1)!)).toMatchObject({ messageId: "m1" });
      expect(await go(box().retry("m2"))).toBe(true);
      expect(await go(box().setAsides())).toMatchObject([
        { messageId: "m2", tries: 0, nextTryAt: now },
        { messageId: "m1" },
      ]);

      expect(await go(box().forget(await claimAgain(), "m1"))).toBe(true);
      lease = null;
      expect(await go(box().setAsides())).toMatchObject([{ messageId: "m2" }]);
      expect(await dealt(await claim(), ["m1", "m2"])).toEqual(["m2"]);
    });

    test("retries only what was set aside", async () => {
      await go(box().begin(await claim(), plan()));
      now += leaseMs;
      await go(box().refuse(await claim(), "m1", "bank.test"));
      await go(box().pass(await claim(), "m2"));
      for (const id of ["m1", "m2", "m3"]) expect(await go(box().retry(id))).toBe(false);
      expect(await as("bob", box().retry("m1"))).toBe(false);
    });

    test("disconnect, and another connection in its place, delete the rows", async () => {
      const rows = async () => [await go(box().setAsides()), await go(box().refusals())];
      const fill = async (id: string) => {
        await go(box().setAside(await claim(id), "m1", "model"));
        await go(box().refuse(await claim(id), "m2", "bank.test"));
      };
      await fill("c1");
      await harness.disconnectGmail("alice");
      expect(await rows()).toEqual([[], {}]);
      await harness.connectMailbox("alice", connection("c2"));
      await fill("c2");
      await harness.connectMailbox("alice", connection("c3"));
      expect(await rows()).toEqual([[], {}]);
      expect(await dealt(await claim("c3"), ["m1", "m2"])).toEqual([]);
    });

    test("finish closes the window and never moves syncedThrough back", async () => {
      const first = await claim();
      await go(box().begin(first, plan()));
      await go(box().countTry(first, "m", 1, 5));
      now = t0 + 7;
      await go(box().finish(first, true));
      expect(await found()).toMatchObject({
        syncedThrough: t0,
        lastImportedAt: t0 + 7,
        lookedBackAt: t0,
        readSenders: plan().senders,
        run: null,
        current: null,
        retryAt: 0,
      });

      now += dueAfterMs;
      const second = await claim();
      await go(box().begin(second, plan({ through: t0 - 50, senders: [] })));
      await go(box().finish(second, false));
      // The senders of the run replace the list: one that left is not read any more.
      expect(await found()).toMatchObject({
        syncedThrough: t0,
        lookedBackAt: t0,
        readSenders: [],
      });
    });

    test("finish without a run writes nothing", async () => {
      const lease = await claim();
      expect(await go(box().finish(lease, true))).toBe(false);
      expect((await found())!.lastImportedAt).toBeNull();
    });

    test("is due when new, when a run waits, and a while after it finished", async () => {
      const due = async () => (await go(box().due())).map((entry) => entry.connectionId);
      expect(await due()).toEqual(["c1"]);
      const lease = await claim();
      expect(await due()).toEqual([]);
      await go(box().begin(lease, plan()));
      now += leaseMs;
      expect(await due()).toEqual(["c1"]);
      await go(box().finish(await claim(), false));
      now += dueAfterMs - 1;
      expect(await due()).toEqual([]);
      expect(await go(box().claim("c1"))).toBeNull();
      now += 1;
      expect(await due()).toEqual(["c1"]);
    });

    test("waits until retryAt, and for good after a refused sign-in", async () => {
      await go(box().fail(await claim(), "temporary", { tries: 1, retryAt: t0 + 100 }));
      expect(await go(box().claim("c1"))).toBeNull();
      expect(await go(box().due())).toEqual([]);
      now = t0 + 100;
      const lease = await claim();
      await go(box().fail(lease, "reconnect"));
      expect((await found())!.retryAt).toBe(t0 + 100);
      now += 10 * dueAfterMs;
      expect(await go(box().claim("c1"))).toBeNull();
      expect(await go(box().due())).toEqual([]);
    });

    test("fail keeps the current email and its count unless told", async () => {
      const lease = await claim();
      await go(box().countTry(lease, "m", 4, 0));
      await go(box().fail(lease, "temporary"));
      expect(await found()).toMatchObject({ current: { id: "m", tries: 4 }, lastError: "temporary" });
      await go(box().fail(await claim(), null, { tries: 3, retryAt: 0 }));
      expect(await found()).toMatchObject({ current: { id: "m", tries: 3 }, lastError: null });
    });

    test("lists the longest waiting first", async () => {
      await harness.connectMailbox("bob", { ...connection("c2"), lastImportedAt: 5 });
      await harness.connectMailbox("carol", { ...connection("c3"), lastImportedAt: 4 });
      expect(await go(box().due())).toEqual([
        { ownerId: "alice", connectionId: "c1" },
        { ownerId: "carol", connectionId: "c3" },
        { ownerId: "bob", connectionId: "c2" },
      ]);
    });

    test("names the Owners with rows that wait for a rate", async () => {
      const waiting = () => go(box().awaitingRates());
      const pend = (owner: string, over: Parameters<typeof row>[0]) =>
        client(harness.adapter, owner).commit([
          addSource(gmail("s")),
          { op: "create", entity: "transaction", row: row(over) },
        ]);
      await pend("alice", { status: "pending", pendingReason: "duplicate" });
      expect(await waiting()).toEqual([]);
      await pend("bob", { status: "pending", pendingReason: "fx" });
      expect(await waiting()).toEqual(["bob"]);
      await client(harness.adapter, "bob").commit([setTx("t", { deletedAt: 1 })]);
      expect(await waiting()).toEqual([]);
    });
  });
}
