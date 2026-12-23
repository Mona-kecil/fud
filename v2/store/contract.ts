import { Effect } from "effect";
import { beforeEach, describe, expect, test } from "vitest";
import { dayStart } from "../core/calendar.ts";
import { defaultSettings, type Edit } from "../core/commit.ts";
import { minor } from "../core/fixtures.ts";
import {
  ChangeId,
  type Actor,
  type LocalDate,
  type Settings,
  type SourceRecord,
  type TimeZone,
} from "../core/model.ts";
import type { TxQuery } from "../core/services.ts";
import {
  addAccount,
  addCategory,
  addSource,
  addTx,
  agent,
  client,
  gmail,
  lock,
  owner,
  series,
  setTx,
  setZone,
  type Harness,
} from "./testing.ts";

const start = (date: string, zone: TimeZone) => dayStart(date as LocalDate, zone);

export function storeContract(name: string, make: () => Promise<Harness>) {
  describe(`Store contract: ${name}`, () => {
    let harness: Harness;
    let alice: ReturnType<typeof client>;
    beforeEach(async () => {
      harness = await make();
      alice = client(harness.adapter);
    });

    const seed = () =>
      alice.commit([
        addCategory("food"),
        addAccount("main"),
        addSource(gmail("s")),
        addTx({ id: "t", occurredAt: start("2026-06-01", "WIB"), reference: "ref-1" }),
      ]);

    describe("commit", () => {
      test("writes rows and one change holding the whole row before and after", async () => {
        expect(await seed()).toBe(1);
        const before = await alice.transaction("t");
        expect(await alice.go(alice.store.commit(owner, [setTx("t", { note: "lunch" })]), 77)).toBe(
          2,
        );
        expect(await alice.transaction("t")).toEqual({ ...before, note: "lunch" });
        const [latest] = await alice.log();
        expect(latest).toEqual({
          id: 2,
          actor: owner,
          at: 77,
          undoes: null,
          entries: [{ entity: "transaction", before, after: { ...before, note: "lunch" } }],
        });
      });

      test("folds several edits to one row into one entry", async () => {
        await seed();
        const before = await alice.transaction("t");
        await alice.commit([setTx("t", { note: "a" }), setTx("t", { counterparty: "Stall" })]);
        const [latest] = await alice.log();
        expect(latest?.entries).toEqual([
          {
            entity: "transaction",
            before,
            after: { ...before, note: "a", counterparty: "Stall" },
          },
        ]);
      });

      test("writes nothing when the edits change nothing", async () => {
        await seed();
        expect(await alice.commit([])).toBeNull();
        expect(
          await alice.commit([
            setTx("t", { note: null }),
            { op: "set", entity: "payee", key: "SHOP", set: { categoryId: null } },
            { op: "set", entity: "settings", set: {} },
            { op: "set", entity: "dismissal", series, set: { endedAt: null } },
            lock(2026, null),
          ]),
        ).toBeNull();
        expect(await alice.commit([setTx("t", { note: "x" }), setTx("t", { note: null })])).toBeNull();
        expect(await alice.log()).toHaveLength(1);
        expect((await alice.go(alice.store.payees({}))).items).toEqual([]);
      });

      test("sets rows that have a default, and reads the default when none is stored", async () => {
        expect(await alice.go(alice.store.settings())).toEqual({
          zone: "WIB",
          transferCheckMinIdr: 25_000_000,
          ownerNames: [],
          senders: defaultSettings.senders,
        });
        await seed();
        await alice.commit([
          { op: "set", entity: "payee", key: "SHOP", set: { categoryId: "food" } },
          { op: "set", entity: "balance", accountId: "main", year: 2026, set: { amount: minor(9) } },
          { op: "set", entity: "dismissal", series, set: { endedAt: 4 } },
          { op: "set", entity: "settings", set: { transferCheckMinIdr: minor(7) } },
          lock(2025),
        ]);
        expect((await alice.go(alice.store.payees({}))).items).toEqual([
          { key: "SHOP", categoryId: "food", suggestedCategoryId: null },
        ]);
        expect(await alice.go(alice.store.balances())).toEqual([
          { accountId: "main", year: 2026, amount: 9 },
        ]);
        expect(await alice.go(alice.store.dismissals())).toEqual([{ ...series, endedAt: 4 }]);
        expect(await alice.go(alice.store.settings())).toEqual({
          ...defaultSettings,
          transferCheckMinIdr: 7,
        });
        expect(await alice.go(alice.store.taxYears())).toEqual([{ year: 2025, lockedAt: 5 }]);
        await alice.commit([
          { op: "set", entity: "balance", accountId: "main", year: 2026, set: { amount: null } },
        ]);
        expect(await alice.go(alice.store.balances())).toEqual([
          { accountId: "main", year: 2026, amount: null },
        ]);
      });

      test("keeps deleted and archived rows", async () => {
        await seed();
        await alice.commit([
          setTx("t", { deletedAt: 9 }),
          { op: "set", entity: "category", id: "food", set: { archivedAt: 9 } },
          { op: "set", entity: "account", id: "main", set: { archivedAt: 9 } },
        ]);
        expect(await alice.transactions({ includeDeleted: false })).toEqual([]);
        expect(await alice.transactions()).toHaveLength(1);
        expect((await alice.go(alice.store.categories()))[0]?.archivedAt).toBe(9);
        expect((await alice.go(alice.store.accounts()))[0]?.archivedAt).toBe(9);
      });

      test("returns the source with its extraction", async () => {
        const source: SourceRecord = {
          ...gmail("s"),
          extraction: {
            model: "parser:fiction",
            promptVersion: "1",
            extractedAt: 3,
            items: [],
          },
        };
        await alice.commit([addSource(source)]);
        expect(await alice.go(alice.store.source("s"))).toEqual(source);
        expect(await alice.go(alice.store.source("none"))).toBeNull();
      });

      test("rejects an edit to a missing row", async () => {
        await seed();
        expect(await alice.rejected([setTx("none", { note: "x" })])).toMatchObject({
          _tag: "NotFound",
          entity: "transaction",
          id: "none",
        });
        expect(
          await alice.rejected([{ op: "set", entity: "category", id: "none", set: { label: "x" } }]),
        ).toMatchObject({ _tag: "NotFound", entity: "category" });
        expect(
          await alice.rejected([{ op: "set", entity: "account", id: "none", set: { label: "x" } }]),
        ).toMatchObject({ _tag: "NotFound", entity: "account" });
      });

      test.each([
        ["source", addTx({ id: "u", sourceId: "none" })],
        ["category", addTx({ id: "u", categoryOverrideId: "none" })],
        ["account", addTx({ id: "u", accountId: "none" })],
        ["category", setTx("t", { categoryOverrideId: "none" })],
        ["account", setTx("t", { accountId: "none" })],
        ["source", addTx({ id: "u", alsoSourceIds: ["s", "none"] })],
        ["source", setTx("t", { alsoSourceIds: ["none"] })],
        ["category", { op: "set", entity: "payee", key: "K", set: { categoryId: "none" } }],
        ["category", { op: "set", entity: "payee", key: "K", set: { suggestedCategoryId: "none" } }],
        [
          "account",
          { op: "set", entity: "balance", accountId: "none", year: 2026, set: { amount: minor(1) } },
        ],
      ] satisfies ReadonlyArray<[string, Edit]>)(
        "rejects a row that points at a missing %s",
        async (entity, edit) => {
          await seed();
          expect(await alice.rejected([edit])).toMatchObject({
            _tag: "NotFound",
            entity,
            id: "none",
          });
          expect(await alice.log()).toHaveLength(1);
        },
      );

      test("accepts a reference to a row the same commit creates, in any order", async () => {
        expect(
          await alice.commit([
            addTx({ id: "t", accountId: "a", categoryOverrideId: "c" }),
            addSource(gmail("s")),
            addCategory("c"),
            addAccount("a"),
          ]),
        ).toBe(1);
      });

      test("names the existing row on a reused id or email", async () => {
        await seed();
        expect(await alice.rejected([addSource(gmail("s", "other"))])).toMatchObject({
          _tag: "Duplicate",
          entity: "source",
          id: "s",
        });
        expect(await alice.rejected([addSource(gmail("s2", "s"))])).toMatchObject({
          _tag: "Duplicate",
          entity: "source",
          id: "s",
        });
        expect(await alice.rejected([addTx({ id: "t" })])).toMatchObject({
          _tag: "Duplicate",
          entity: "transaction",
          id: "t",
        });
        expect(await alice.rejected([addCategory("food")])).toMatchObject({ _tag: "Duplicate" });
        expect(await alice.commit([addSource(gmail("s3", "s", "other@example.test"))])).toBe(2);
      });

      // Bills, tips and refunds reuse one.
      test("lets rows repeat a reference", async () => {
        await seed();
        await alice.commit([
          addTx({ id: "u", itemIndex: 1, reference: "ref-1" }),
          addTx({ id: "v", itemIndex: 2, reference: "ref-1" }),
        ]);
        expect((await alice.transactions()).map((row) => row.reference)).toEqual([
          "ref-1",
          "ref-1",
          "ref-1",
        ]);
      });

      test("finds duplicates inside one commit", async () => {
        expect(
          await alice.rejected([addSource(gmail("a", "m")), addSource(gmail("b", "m"))]),
        ).toMatchObject({ _tag: "Duplicate", id: "a" });
        expect(
          await alice.rejected([
            addSource(gmail("s")),
            addTx({ id: "x" }),
            addTx({ id: "x", itemIndex: 1 }),
          ]),
        ).toMatchObject({ _tag: "Duplicate", id: "x" });
      });

      test("leaves rows, entries and numbers untouched when it fails", async () => {
        await seed();
        const before = [await alice.transactions(), await alice.log()];
        await alice.rejected([setTx("t", { note: "half" }), setTx("none", { note: "x" })]);
        await alice.rejected([setTx("t", { note: "half" })], agent("nobody"));
        expect([await alice.transactions(), await alice.log()]).toEqual(before);
        expect(await alice.commit([setTx("t", { note: "next" })])).toBe(2);
      });
    });

    describe("locked years", () => {
      const locked = async () => {
        await seed();
        await alice.commit([lock(2026)]);
      };
      const june = start("2026-06-02", "WIB");

      test.each([
        ["a new row in the year", addTx({ id: "u", occurredAt: june })],
        ["an edit to a row in the year", setTx("t", { note: "x" })],
        ["a delete", setTx("t", { deletedAt: 1 })],
        ["a move out of the year", setTx("t", { occurredAt: start("2027-02-01", "WIB") })],
        [
          "a balance for the year",
          { op: "set", entity: "balance", accountId: "main", year: 2026, set: { amount: minor(1) } },
        ],
        ["a time zone change", setZone("WIT")],
      ] satisfies ReadonlyArray<[string, Edit]>)("refuses %s", async (_, edit) => {
        await locked();
        expect(await alice.rejected([edit])).toMatchObject({ _tag: "YearLocked", year: 2026 });
        expect(await alice.log()).toHaveLength(2);
      });

      test("refuses a move into the year", async () => {
        await locked();
        await alice.commit([addTx({ id: "u", occurredAt: start("2027-02-01", "WIB") })]);
        expect(await alice.rejected([setTx("u", { occurredAt: june })])).toMatchObject({
          _tag: "YearLocked",
          year: 2026,
        });
      });

      test("allows other years, and everything again after unlock", async () => {
        await locked();
        expect(
          await alice.commit([
            addTx({ id: "u", occurredAt: start("2027-02-01", "WIB") }),
            { op: "set", entity: "balance", accountId: "main", year: 2027, set: { amount: minor(1) } },
          ]),
        ).toBe(3);
        expect(await alice.commit([lock(2026, null)])).toBe(4);
        expect(await alice.commit([setTx("t", { note: "x" }), setZone("WIT")])).toBe(5);
      });

      test("lets a row in the year take a source, and nothing with it, and undoes that", async () => {
        await locked();
        await alice.commit([addSource(gmail("later"))]);
        const join = setTx("t", { alsoSourceIds: ["later"] });
        expect(
          await alice.rejected([setTx("t", { alsoSourceIds: ["later"], note: "x" })]),
        ).toMatchObject({ _tag: "YearLocked" });
        expect(await alice.rejected([setTx("t", { alsoSourceIds: ["nowhere"] })])).toMatchObject({
          _tag: "NotFound",
          entity: "source",
        });
        expect(await alice.commit([join])).toBe(4);
        expect((await alice.transaction("t"))?.alsoSourceIds).toEqual(["later"]);
        expect(await alice.undo(4)).toBe(5);
        expect((await alice.transaction("t"))?.alsoSourceIds).toEqual([]);
      });

      test("judges a commit by the lock before and after it, not by edit order", async () => {
        await locked();
        expect(
          await alice.rejected([lock(2026, null), setTx("t", { note: "x" }), lock(2026, 8)]),
        ).toMatchObject({ _tag: "YearLocked" });
        expect(await alice.commit([setTx("t", { note: "x" }), lock(2026, null)])).toBe(3);
        expect(await alice.commit([lock(2026), setTx("t", { note: "y" })])).toBe(4);
      });

      test("refuses to lock a year with pending rows", async () => {
        await seed();
        await alice.commit([setTx("t", { status: "pending", pendingReason: "fx" })]);
        expect(await alice.rejected([lock(2026)])).toMatchObject({
          _tag: "YearHasPending",
          year: 2026,
        });
        expect(
          await alice.rejected([
            addTx({ id: "u", status: "pending", pendingReason: "fx", occurredAt: june }),
            lock(2026),
          ]),
        ).toMatchObject({ _tag: "YearHasPending" });
        expect(await alice.commit([lock(2025)])).toBe(3);
        expect(
          await alice.commit([setTx("t", { status: "posted", pendingReason: null }), lock(2026)]),
        ).toBe(4);
      });

      test("locks a year whose pending rows are deleted", async () => {
        await seed();
        await alice.commit([setTx("t", { status: "pending", pendingReason: "fx", deletedAt: 1 })]);
        expect(await alice.commit([lock(2026)])).toBe(3);
      });

      test.each(["WIB", "WITA", "WIT"] as const)("cuts the year at midnight in %s", async (zone) => {
        const newYear = start("2027-01-01", zone);
        await alice.commit([setZone(zone), addSource(gmail("s"))]);
        await alice.commit([
          addTx({ id: "last", occurredAt: newYear - 1 }),
          addTx({ id: "first", occurredAt: newYear }),
        ]);
        await alice.commit([lock(2026)]);
        expect(await alice.rejected([setTx("last", { note: "x" })])).toMatchObject({ year: 2026 });
        expect(await alice.commit([setTx("first", { note: "x" })])).toBe(4);
        await alice.commit([
          addTx({
            id: "pending",
            status: "pending",
            pendingReason: "fx",
            occurredAt: start("2028-01-01", zone) - 1,
          }),
        ]);
        expect(await alice.rejected([lock(2027)])).toMatchObject({ _tag: "YearHasPending" });
        expect(await alice.commit([lock(2028)])).toBe(6);
      });
    });

    describe("Owners", () => {
      test("never see or change each other's rows", async () => {
        const bob = client(harness.adapter, "bob");
        await seed();
        expect(await bob.transactions()).toEqual([]);
        expect(await bob.log()).toEqual([]);
        expect(await bob.go(bob.store.source("s"))).toBeNull();
        expect(await bob.go(bob.store.categories())).toEqual([]);
        expect(await bob.rejected([setTx("t", { note: "bob" })])).toMatchObject({
          _tag: "NotFound",
        });
        expect(await bob.undoRejected(1)).toMatchObject({ _tag: "NotFound", entity: "change" });
        expect(
          await bob.commit([
            addSource(gmail("s")),
            addTx({ id: "t", reference: "ref-1", counterparty: "Bob's" }),
          ]),
        ).toBe(1);
        await bob.commit([setTx("t", { note: "bob" }), lock(1970)]);
        expect((await alice.transaction("t"))?.note).toBeNull();
        expect((await alice.transaction("t"))?.counterparty).toBe("Shop");
        expect(await alice.go(alice.store.taxYears())).toEqual([]);
        expect(await bob.undo(2)).toBe(3);
        expect(await alice.go(alice.store.source("s"))).toEqual(gmail("s"));
        expect(await alice.log()).toHaveLength(1);
      });

      test("do not lend each other a grant or a Gmail connection", async () => {
        const bob = client(harness.adapter, "bob");
        await harness.grant("alice", "c", "write");
        await harness.connectGmail("alice", "g");
        expect(await bob.rejected([addSource(gmail("s"))], agent("c"))).toMatchObject({
          _tag: "GuardFailed",
        });
        expect(
          await bob.rejected([addSource(gmail("s"))], owner, { gmailConnectionId: "g" }),
        ).toMatchObject({ _tag: "GuardFailed" });
      });
    });

    describe("guards", () => {
      test("let an agent write only with a live write grant", async () => {
        const write = () => alice.rejected([addSource(gmail("s"))], agent("c"));
        expect(await write()).toMatchObject({ _tag: "GuardFailed" });
        await harness.grant("alice", "c", "read");
        expect(await write()).toMatchObject({ _tag: "GuardFailed" });
        await harness.grant("alice", "c", "write");
        expect(await alice.commit([addSource(gmail("s"))], agent("c"))).toBe(1);
        expect((await alice.log())[0]?.actor).toEqual(agent("c"));
        await harness.revoke("alice", "c");
        expect(
          await alice.rejected([addSource(gmail("s2"))], agent("c")),
        ).toMatchObject({ _tag: "GuardFailed" });
        await harness.grant("alice", "c", "write");
        await alice.commit([addCategory("x")], agent("c"));
        await harness.revoke("alice", "c");
        expect(await alice.undoRejected(2, agent("c"))).toMatchObject({ _tag: "GuardFailed" });
      });

      test("let ingestion write only through the live Gmail connection", async () => {
        const job: Actor = { kind: "system", job: "gmail" };
        const guard = { gmailConnectionId: "g1" };
        expect(await alice.rejected([addSource(gmail("s"))], job, guard)).toMatchObject({
          _tag: "GuardFailed",
        });
        await harness.connectGmail("alice", "g1");
        expect(await alice.commit([addSource(gmail("s"))], job, guard)).toBe(1);
        await harness.disconnectGmail("alice");
        await harness.connectGmail("alice", "g2");
        expect(await alice.rejected([addSource(gmail("s2"))], job, guard)).toMatchObject({
          _tag: "GuardFailed",
        });
        expect(await alice.log()).toHaveLength(1);
      });

      test("require both the grant and the connection when both apply", async () => {
        const guard = { gmailConnectionId: "g" };
        await harness.connectGmail("alice", "g");
        expect(await alice.rejected([addSource(gmail("s"))], agent("c"), guard)).toMatchObject({
          _tag: "GuardFailed",
        });
        await harness.grant("alice", "c", "write");
        expect(await alice.commit([addSource(gmail("s"))], agent("c"), guard)).toBe(1);
      });

      test("hold when the grant dies as another commit takes the number", async () => {
        await seed();
        await harness.grant("alice", "c", "write");
        let raced = false;
        const racing = client({
          ...harness.adapter,
          append: (write) =>
            Effect.gen(function* () {
              if (!raced) {
                raced = true;
                yield* Effect.promise(async () => {
                  await harness.revoke("alice", "c");
                  await alice.commit([setTx("t", { note: "owner" })]);
                });
              }
              return yield* harness.adapter.append(write);
            }),
        });
        expect(
          await racing.rejected(
            [setTx("t", { counterparty: "agent" }), addCategory("agent")],
            agent("c"),
          ),
        ).toMatchObject({ _tag: "GuardFailed" });
        expect((await alice.transaction("t"))?.counterparty).toBe("Shop");
        expect(await alice.go(alice.store.categories())).toHaveLength(1);
        const log = await alice.log();
        expect(log.map((change) => change.entries.length)).toEqual([1, 4]);
      });
    });

    describe("concurrency", () => {
      test("lands two concurrent commits with different numbers and correct before rows", async () => {
        await seed();
        let loads = 0;
        let release = () => {};
        const both = new Promise<void>((resolve) => (release = resolve));
        const together = client({
          ...harness.adapter,
          load: (request) =>
            harness.adapter.load(request).pipe(
              Effect.tap(() =>
                Effect.promise(() => {
                  if (++loads === 2) release();
                  return both;
                }),
              ),
            ),
        });
        const numbers = await Promise.all([
          together.commit([setTx("t", { note: "one" })]),
          together.commit([setTx("t", { counterparty: "Two" })]),
        ]);
        expect([...numbers].sort()).toEqual([2, 3]);
        expect(loads).toBe(3);
        const [second, first] = await alice.log();
        expect(second?.entries[0]?.before).toEqual(first?.entries[0]?.after);
        expect(await alice.transaction("t")).toMatchObject({ note: "one", counterparty: "Two" });
      });

      test("gives up with Conflict after five taken numbers", async () => {
        await seed();
        let attempts = 0;
        const contended = client({
          ...harness.adapter,
          load: (request) =>
            harness.adapter.load(request).pipe(
              Effect.tap(() =>
                Effect.promise(() =>
                  alice.commit([setTx("t", { note: `rival ${++attempts}` })]),
                ),
              ),
            ),
        });
        expect(await contended.rejected([setTx("t", { counterparty: "Never" })])).toMatchObject({
          _tag: "Conflict",
          change: null,
        });
        expect(attempts).toBe(5);
        expect((await alice.transaction("t"))?.counterparty).toBe("Shop");
        expect(await alice.log()).toHaveLength(6);
      });
    });

    describe("undo", () => {
      test("restores the rows before, as a new change", async () => {
        await seed();
        const before = await alice.transaction("t");
        await alice.commit([setTx("t", { note: "x" })]);
        expect(await alice.undo(2)).toBe(3);
        expect(await alice.transaction("t")).toEqual(before);
        expect((await alice.log())[0]).toMatchObject({ id: 3, undoes: 2 });
      });

      test("redoes when it undoes an undo", async () => {
        await seed();
        await alice.commit([setTx("t", { note: "x" })]);
        await alice.undo(2);
        expect(await alice.undo(3)).toBe(4);
        expect((await alice.transaction("t"))?.note).toBe("x");
      });

      test("deletes and archives what a change created, and keeps the source", async () => {
        await seed();
        await alice.go(alice.store.undo(owner, ChangeId.make(1)), 50);
        expect((await alice.transaction("t"))?.deletedAt).toBe(50);
        expect((await alice.go(alice.store.categories()))[0]?.archivedAt).toBe(50);
        expect((await alice.go(alice.store.accounts()))[0]?.archivedAt).toBe(50);
        expect(await alice.go(alice.store.source("s"))).toEqual(gmail("s"));
        expect(await alice.rejected([addSource(gmail("again", "s"))])).toMatchObject({
          _tag: "Duplicate",
          id: "s",
        });
      });

      test("redoes an undone create", async () => {
        await seed();
        const created = await alice.transaction("t");
        await alice.undo(1);
        await alice.undo(2);
        expect(await alice.transaction("t")).toEqual(created);
      });

      test("sets rows with a default back", async () => {
        await seed();
        await alice.commit([
          { op: "set", entity: "payee", key: "SHOP", set: { categoryId: "food" } },
          setZone("WIT"),
          lock(2025),
        ]);
        await alice.undo(2);
        expect((await alice.go(alice.store.payees({}))).items).toEqual([
          { key: "SHOP", categoryId: null, suggestedCategoryId: null },
        ]);
        expect((await alice.go(alice.store.settings())).zone).toBe("WIB");
        expect(await alice.go(alice.store.taxYears())).toEqual([{ year: 2025, lockedAt: null }]);
      });

      test("refuses when a later change touched one of the rows", async () => {
        await seed();
        await alice.commit([setTx("t", { note: "x" })]);
        await alice.commit([addCategory("other")]);
        await alice.commit([setTx("t", { counterparty: "Later" })]);
        expect(await alice.undoRejected(2)).toMatchObject({ _tag: "Conflict", change: 4 });
        expect(await alice.undoRejected(1)).toMatchObject({ _tag: "Conflict", change: 2 });
        expect(await alice.undo(3)).toBe(5);
        expect(await alice.undoRejected(3)).toMatchObject({ _tag: "Conflict", change: 5 });
      });

      test("ignores later changes to rows the change only pointed at", async () => {
        await seed();
        await alice.commit([setTx("t", { categoryOverrideId: "food" })]);
        await alice.commit([{ op: "set", entity: "category", id: "food", set: { label: "Meals" } }]);
        expect(await alice.undo(2)).toBe(4);
      });

      test("refuses a change that does not exist", async () => {
        expect(await alice.undoRejected(9)).toMatchObject({ _tag: "NotFound", entity: "change" });
      });

      test("obeys locked years", async () => {
        await seed();
        await alice.commit([setTx("t", { note: "x" })]);
        await alice.commit([lock(2026)]);
        expect(await alice.undoRejected(2)).toMatchObject({ _tag: "YearLocked" });
        expect(await alice.undo(3)).toBe(4);
        expect(await alice.undo(2)).toBe(5);
      });

      test("undoes a change that edited a row and locked its year", async () => {
        await seed();
        await alice.commit([setTx("t", { note: "x" }), lock(2026)]);
        expect(await alice.undo(2)).toBe(3);
        expect((await alice.transaction("t"))?.note).toBeNull();
      });
    });

    describe("senders", () => {
      test.each([
        ["an uppercase domain", [{ kind: "domain", domain: "BCA.co.id" }]],
        ["a quoted subject", [{ kind: "forwarded", subject: 'a" OR "b' }]],
        [
          "51 senders",
          Array.from({ length: 51 }, (_, n) => ({ kind: "domain", domain: `s${n}.test` })),
        ],
      ] as ReadonlyArray<readonly [string, Settings["senders"]]>)(
        "a commit refuses %s, and writes nothing",
        async (_, senders) => {
          await expect(
            alice.commit([{ op: "set", entity: "settings", set: { senders } }]),
          ).rejects.toThrow(/settings/i);
          expect(await alice.log()).toEqual([]);
        },
      );
    });

    describe("reads", () => {
      const spread = () =>
        alice.commit([
          addSource(gmail("s")),
          ...["a", "b", "c", "d", "e", "f", "g"].map((id, index) =>
            addTx({ id, itemIndex: index, occurredAt: index < 5 ? 100 : 200 + index }),
          ),
        ]);

      test("pages newest first across rows that share a time", async () => {
        await spread();
        const seen: string[] = [];
        let query: TxQuery = { limit: 2 };
        for (let pages = 0; pages < 10; pages++) {
          const page = await alice.go(alice.store.transactions(query));
          seen.push(...page.items.map((entry) => entry.id));
          if (!page.next) break;
          query = { limit: 2, after: page.next };
        }
        expect(seen).toEqual(["g", "f", "e", "d", "c", "b", "a"]);
      });

      test("filters by time, payee, status and deletion", async () => {
        await spread();
        await alice.commit([
          setTx("a", { payeeKey: "OTHER" }),
          setTx("b", { status: "pending", pendingReason: "fx" }),
          setTx("c", { deletedAt: 1 }),
        ]);
        const ids = async (query: TxQuery) =>
          (await alice.go(alice.store.transactions(query))).items.map((entry) => entry.id);
        expect(await ids({})).toEqual(["g", "f", "e", "d", "b", "a"]);
        expect(await ids({ includeDeleted: true, before: 101 })).toEqual(["e", "d", "c", "b", "a"]);
        expect(await ids({ from: 205, before: 206 })).toEqual(["f"]);
        expect(await ids({ payeeKey: "OTHER" })).toEqual(["a"]);
        expect(await ids({ status: "pending" })).toEqual(["b"]);
      });

      test("pages payees by key and changes newest first", async () => {
        const keys = ["b", "A", "é", "\u{1F35C}", "\uFFFD", "a"];
        await alice.commit([addCategory("c")]);
        for (const key of keys)
          await alice.commit([{ op: "set", entity: "payee", key, set: { categoryId: "c" } }]);
        const first = await alice.go(alice.store.payees({ limit: 4 }));
        const rest = await alice.go(alice.store.payees({ limit: 4, after: first.next! }));
        expect([...first.items, ...rest.items].map((payee) => payee.key)).toEqual([
          "A",
          "a",
          "b",
          "é",
          "\uFFFD",
          "\u{1F35C}",
        ]);
        expect(rest.next).toBeNull();
        const page = await alice.go(alice.store.changes({ limit: 4 }));
        const older = await alice.go(alice.store.changes({ limit: 4, after: page.next! }));
        expect([...page.items, ...older.items].map((change) => change.id)).toEqual([
          7, 6, 5, 4, 3, 2, 1,
        ]);
        expect(older.next).toBeNull();
      });
    });

    describe("settings", () => {
      test("keeps the Owner's names and sender list", async () => {
        const set = {
          ownerNames: ["Nara Contoh"],
          senders: [
            { kind: "domain" as const, domain: "bank.example.test" },
            { kind: "forwarded" as const, subject: "Fwd: Receipt" },
          ],
        };
        await alice.commit([{ op: "set", entity: "settings", set }]);
        expect(await alice.go(alice.store.settings())).toMatchObject(set);
        expect((await alice.log())[0]?.entries[0]?.after).toMatchObject(set);
      });
    });

    describe("a second source", () => {
      test("joins a row that exists or arrives in the same commit, and undo takes it off", async () => {
        await seed();
        await alice.commit([addSource(gmail("s2")), setTx("t", { alsoSourceIds: ["s2"] })]);
        expect((await alice.transaction("t"))?.alsoSourceIds).toEqual(["s2"]);
        await alice.commit([addSource(gmail("s3")), setTx("t", { alsoSourceIds: ["s2", "s3"] })]);
        await alice.undo(3);
        expect((await alice.transaction("t"))?.alsoSourceIds).toEqual(["s2"]);
        expect(await alice.go(alice.store.source("s3"))).toEqual(gmail("s3"));
      });
    });

    describe("a pinned head", () => {
      const pinned = (head: number) => ({ head });

      test("lands when nothing moved", async () => {
        expect(await alice.commit([addSource(gmail("a"))], owner, pinned(0))).toBe(1);
        expect(await alice.commit([addSource(gmail("b"))], owner, pinned(1))).toBe(2);
      });

      test("gives Conflict when the head moved, after one load", async () => {
        await seed();
        let loads = 0;
        const counted = client({
          ...harness.adapter,
          load: (request) => {
            loads++;
            return harness.adapter.load(request);
          },
        });
        expect(
          await counted.rejected([addSource(gmail("late"))], owner, pinned(0)),
        ).toMatchObject({ _tag: "Conflict", change: null });
        expect(loads).toBe(1);
        expect(await alice.log()).toHaveLength(1);
      });

      test("says Conflict before it judges stale edits", async () => {
        await seed();
        expect(await alice.rejected([addSource(gmail("s"))], owner, pinned(0))).toMatchObject({
          _tag: "Conflict",
        });
        expect(await alice.rejected([], owner, pinned(0))).toMatchObject({ _tag: "Conflict" });
      });

      test("gives Conflict when another commit takes the number after the load", async () => {
        await seed();
        let loads = 0;
        const raced = client({
          ...harness.adapter,
          load: (request) => {
            loads++;
            return harness.adapter.load(request);
          },
          append: (write) =>
            Effect.promise(() => alice.commit([setTx("t", { note: "rival" })])).pipe(
              Effect.andThen(harness.adapter.append(write)),
            ),
        });
        expect(
          await raced.rejected([setTx("t", { counterparty: "Stale" })], owner, pinned(1)),
        ).toMatchObject({ _tag: "Conflict" });
        expect(loads).toBe(1);
        expect((await alice.transaction("t"))?.counterparty).toBe("Shop");
      });
    });

    describe("recording reads", () => {
      const byId = <A extends { id: string }>(rows: ReadonlyArray<A>) =>
        rows.map((row) => row.id).sort();

      test("basis holds the head, settings, categories, accounts and years", async () => {
        expect(await alice.go(alice.store.basis())).toEqual({
          head: 0,
          settings: defaultSettings,
          categories: [],
          accounts: [],
          taxYears: [],
        });
        await seed();
        await alice.commit([addCategory("b"), addAccount("other"), lock(2025)]);
        const basis = await alice.go(alice.store.basis());
        expect(basis.head).toBe(2);
        expect(byId(basis.categories)).toEqual(["b", "food"]);
        expect(byId(basis.accounts)).toEqual(["main", "other"]);
        expect(basis.taxYears).toEqual([{ year: 2025, lockedAt: 5 }]);
        expect(basis.settings).toEqual(defaultSettings);
      });

      test("nearby finds rows in any window, deleted ones too, and payees", async () => {
        await alice.commit([
          addSource(gmail("s")),
          addCategory("c"),
          ...[10, 20, 30, 40, 50].map((at, index) =>
            addTx({ id: `t${at}`, itemIndex: index, occurredAt: at }),
          ),
          addTx({ id: "gone", occurredAt: 20, deletedAt: 1 }),
          { op: "set", entity: "payee", key: "SHOP", set: { categoryId: "c" } },
          { op: "set", entity: "payee", key: "OTHER", set: { suggestedCategoryId: "c" } },
        ]);
        const found = await alice.go(
          alice.store.nearby({
            windows: [
              { from: 10, before: 20 },
              { from: 15, before: 31 },
              { from: 50, before: 51 },
            ],
            payeeKeys: ["SHOP", "NOBODY"],
          }),
        );
        expect(byId(found.rows)).toEqual(["gone", "t10", "t20", "t30", "t50"]);
        expect(found.payees).toEqual([{ key: "SHOP", categoryId: "c", suggestedCategoryId: null }]);
        expect(found.rows.find((row) => row.id === "t10")).toEqual(await alice.transaction("t10"));
      });

      test("nearby gives a row once, however many windows hold it", async () => {
        await seed();
        const all = { from: 0, before: Number.MAX_SAFE_INTEGER };
        for (const payeeKeys of [[], ["SHOP"]]) {
          const found = await alice.go(
            alice.store.nearby({ windows: [all, all, all], payeeKeys }),
          );
          expect(byId(found.rows)).toEqual(["t"]);
        }
      });

      test("nearby and sourcesById answer each part alone, and nothing for nothing", async () => {
        await seed();
        const nothing = { windows: [], payeeKeys: [] };
        expect(await alice.go(alice.store.nearby(nothing))).toEqual({ rows: [], payees: [] });
        expect(await alice.go(alice.store.sourcesById([]))).toEqual([]);
        await alice.commit([addSource(gmail("s2"))]);
        expect(byId(await alice.go(alice.store.sourcesById(["s2", "s", "none"])))).toEqual([
          "s",
          "s2",
        ]);
      });

      test("never cross Owners", async () => {
        const bob = client(harness.adapter, "bob");
        await seed();
        const all = {
          windows: [{ from: 0, before: Number.MAX_SAFE_INTEGER }],
          payeeKeys: ["SHOP"],
        };
        expect(await bob.go(bob.store.nearby(all))).toEqual({ rows: [], payees: [] });
        expect(await bob.go(bob.store.sourcesById(["s"]))).toEqual([]);
        expect(await bob.go(bob.store.basis())).toMatchObject({ head: 0, categories: [] });
      });
    });

    describe("rate cache", () => {
      const day = "2026-06-06" as LocalDate;
      const friday = "2026-06-05" as LocalDate;

      test("keeps the first rate stored for a currency and date", async () => {
        const go = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
        expect(await go(harness.rates.get("USD", day))).toBeNull();
        await go(harness.rates.put("USD", day, { rate: "18420.5", date: friday }));
        await go(harness.rates.put("USD", day, { rate: "1", date: day }));
        expect(await go(harness.rates.get("USD", day))).toEqual({ rate: "18420.5", date: friday });
        expect(await go(harness.rates.get("JPY", day))).toBeNull();
        expect(await go(harness.rates.get("USD", friday))).toBeNull();
      });

      test("remembers when a currency was last refused", async () => {
        const go = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect);
        expect(await go(harness.rates.unservedAt("TWD"))).toBeNull();
        await go(harness.rates.markUnserved("TWD", 1));
        await go(harness.rates.markUnserved("TWD", 2));
        expect(await go(harness.rates.unservedAt("TWD"))).toBe(2);
        expect(await go(harness.rates.unservedAt("USD"))).toBeNull();
      });
    });

    test("commits 500 edits at once", async () => {
      await alice.commit([addSource(gmail("s")), addCategory("c")]);
      const ids = Array.from({ length: 499 }, (_, index) => `t${index}`);
      const creates = ids.map((id, index) =>
        addTx({ id, itemIndex: index, occurredAt: index, reference: id }),
      );
      expect(
        await alice.commit([
          ...creates,
          { op: "set", entity: "payee", key: "SHOP", set: { categoryId: "c" } },
        ]),
      ).toBe(2);
      expect(await alice.commit(ids.map((id) => setTx(id, { note: "bulk" })))).toBe(3);
      const page = await alice.go(alice.store.transactions({ limit: 500 }));
      expect(page.items).toHaveLength(499);
      expect(page.items.every((entry) => entry.note === "bulk")).toBe(true);
      expect((await alice.log())[0]?.entries).toHaveLength(499);
      expect(await alice.undo(3)).toBe(4);
    });
  });
}
