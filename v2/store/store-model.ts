import { assert, expect, g, generated, host, test, type Choice } from "@anomaly/tear/mbt";
import { Effect, Result } from "effect";
import { taxYear } from "../core/calendar.ts";
import { keyOf, makeStore, rowId, type Edit, type Guard } from "../core/commit.ts";
import type { Actor, Change, ChangeId, Entity, Transaction } from "../core/model.ts";
import type { Adapter } from "../core/services.ts";
import {
  addCategory,
  addSource,
  addTx,
  agent,
  gmail,
  lock,
  owner,
  run,
  setTx,
  type Harness,
} from "./testing.ts";

const people = ["alice", "bob"] as const;
type Person = (typeof people)[number];

const june = Date.UTC(2026, 5, 1);
const nextJune = Date.UTC(2027, 5, 1);

type By = "owner" | "agent" | "gmail";
/** Microtasks each commit waits before it loads and before it appends, so tear picks the overlap. */
type Pace = readonly [number, number];

type Write = { person: Person; by: By; pace: Pace } & (
  | { op: "create"; message: string; reference: string | null; occurredAt: number }
  | { op: "edit"; id: string; note: string }
  | { op: "move"; id: string; occurredAt: number }
  | { op: "delete"; id: string }
  | { op: "recategorize"; category: string | null }
  | { op: "lock"; year: number; locked: boolean }
  | { op: "undo"; change: number }
);

type Switch = { person: Person; wait: number } & {
  op: "connect" | "disconnect" | "grant" | "revoke";
};

type Act = Write | Switch;

/** A guard that died. No change above `head` may carry its actor. */
type Dead = { actor: string; head: number };

/** One Owner as the model drives it: the live ids and the dead ones. */
type Seat = {
  id: string;
  connections: number;
  consents: number;
  connection: string | null;
  consent: string | null;
  dead: Dead[];
  sources: string[];
};

type App = {
  harness: Harness;
  seats: Record<Person, Seat>;
  rows: number;
  clock: number;
  /** One database call at a time, in the order asked, so a D1 run replays. */
  turn: Promise<unknown>;
};

const pause = async (hops: number) => {
  for (let hop = 0; hop < hops; hop++) await null;
};

function inTurn<A>(app: App, use: () => Promise<A>): Promise<A> {
  const result = app.turn.then(use);
  app.turn = result.catch(() => undefined);
  return result;
}

function paced(app: App, ownerId: string, [beforeLoad, beforeAppend]: Pace): Adapter {
  const { adapter } = app.harness;
  const queued = <A, E>(hops: number, call: () => Parameters<typeof run<A, E>>[1]) =>
    Effect.promise(async () => {
      await pause(hops);
      return inTurn(app, () => run(ownerId, Effect.result(call())));
    }).pipe(
      Effect.flatMap((result) =>
        Result.isFailure(result) ? Effect.fail(result.failure) : Effect.succeed(result.success),
      ),
    );
  return {
    ...adapter,
    load: (request) => queued(beforeLoad, () => adapter.load(request)),
    append: (write) => queued(beforeAppend, () => adapter.append(write)),
  };
}

const actorKey = (actor: Actor) =>
  actor.kind === "agent" ? actor.consentId : actor.kind === "system" ? actor.job : "owner";

async function flip(app: App, action: Switch): Promise<string> {
  const seat = app.seats[action.person];
  const { harness } = app;
  await pause(action.wait);
  // Ids are fresh each time, so a dead one stays dead for the rest of the trial.
  let dead: string | null = null;
  if (action.op === "connect") {
    dead = seat.connection;
    seat.connection = `gmail-${++seat.connections}`;
    const id = `${seat.id}:${seat.connection}`;
    await inTurn(app, async () => {
      await harness.disconnectGmail(seat.id);
      await harness.connectGmail(seat.id, id);
    });
  } else if (action.op === "disconnect") {
    dead = seat.connection;
    seat.connection = null;
    await inTurn(app, async () => harness.disconnectGmail(seat.id));
  } else if (action.op === "grant") {
    const consent = `consent-${++seat.consents}`;
    seat.consent = consent;
    await inTurn(app, async () => harness.grant(seat.id, consent, "write"));
  } else {
    const consent = seat.consent;
    dead = consent;
    seat.consent = null;
    if (consent) await inTurn(app, async () => harness.revoke(seat.id, consent));
  }
  if (dead !== null) {
    // Read after the switch landed: every later change must have been refused.
    const latest = await inTurn(app, () =>
      run(seat.id, harness.adapter.changes({ limit: 1 })),
    );
    seat.dead.push({ actor: dead, head: latest.items[0]?.id ?? 0 });
  }
  return "switched";
}

async function write(app: App, action: Write): Promise<string> {
  const seat = app.seats[action.person];
  const store = makeStore(paced(app, seat.id, action.pace));
  // A dead id is still sent: the store has to refuse it.
  const connection = seat.connection ?? `gmail-${seat.connections}`;
  const consent = seat.consent ?? `consent-${seat.consents}`;
  const actor: Actor =
    action.by === "agent"
      ? agent(consent)
      : action.by === "gmail"
        ? { kind: "system", job: connection }
        : owner;
  const guard: Guard | undefined =
    action.by === "gmail" ? { gmailConnectionId: `${seat.id}:${connection}` } : undefined;

  const edits = (): ReadonlyArray<Edit> => {
    switch (action.op) {
      case "create": {
        const n = ++app.rows;
        seat.sources.push(`s${n}`);
        return [
          addSource(gmail(`s${n}`, action.message)),
          addTx({
            id: `t${n}`,
            sourceId: `s${n}`,
            reference: action.reference,
            occurredAt: action.occurredAt,
          }),
        ];
      }
      case "edit":
        return [setTx(action.id, { note: action.note })];
      case "move":
        return [setTx(action.id, { occurredAt: action.occurredAt })];
      case "delete":
        return [setTx(action.id, { deletedAt: 1 })];
      case "recategorize":
        return [
          { op: "set", entity: "payee", key: "SHOP", set: { categoryId: action.category } },
        ];
      case "lock":
        return [lock(action.year, action.locked ? 1 : null)];
      case "undo":
        return [];
    }
  };
  const effect =
    action.op === "undo"
      ? store.undo(actor, action.change as ChangeId)
      : store.commit(actor, edits(), guard);
  const result = await run(seat.id, Effect.result(effect), ++app.clock);
  if (Result.isFailure(result)) return result.failure._tag;
  return result.success === null ? "nothing" : "written";
}

async function read(app: App, seat: Seat) {
  const { adapter } = app.harness;
  const get = <A, E>(effect: Parameters<typeof run<A, E>>[1]) => run(seat.id, effect);
  const sources = [];
  for (const id of seat.sources) {
    const source = await get(adapter.source(id));
    if (source) sources.push(source);
  }
  return {
    transactions: (await get(adapter.transactions({ includeDeleted: true, limit: 500 }))).items,
    sources,
    categories: await get(adapter.categories()),
    payees: (await get(adapter.payees({}))).items,
    taxYears: await get(adapter.taxYears()),
    log: [...(await get(adapter.changes({ limit: 500 }))).items].reverse(),
    dead: [...seat.dead],
  };
}

type Rows = Awaited<ReturnType<typeof read>>;
type Snapshot = Record<Person, Rows>;

// Plain objects, not Maps: tear's `toEqual` reports any two Maps as equal.
const rebuilt = (log: ReadonlyArray<Change>) =>
  Object.fromEntries(
    log.flatMap((change) =>
      change.entries.map(({ entity, after }) => [rowId(entity, keyOf(entity, after)), after]),
    ),
  );

const stored = (rows: Rows) => {
  const lists: Array<[Entity, ReadonlyArray<object>]> = [
    ["transaction", rows.transactions],
    ["source", rows.sources],
    ["category", rows.categories],
    ["payee", rows.payees],
    ["taxYear", rows.taxYears],
  ];
  return Object.fromEntries(
    lists.flatMap(([entity, list]) =>
      list.map((entry) => [rowId(entity, keyOf(entity, entry)), entry]),
    ),
  );
};

/** Every change that moved a transaction dated in a year locked both before and after it. */
function movedWhileLocked(log: ReadonlyArray<Change>) {
  const locked = new Set<number>();
  const moved: number[] = [];
  for (const change of log) {
    const before = new Set(locked);
    for (const entry of change.entries)
      if (entry.entity === "taxYear") {
        if (entry.after.lockedAt === null) locked.delete(entry.after.year);
        else locked.add(entry.after.year);
      }
    const closed = (row: Transaction | null) => {
      if (row === null) return false;
      const year = taxYear(row.occurredAt, "WIB");
      return before.has(year) && locked.has(year);
    };
    for (const entry of change.entries)
      if (entry.entity === "transaction" && (closed(entry.before) || closed(entry.after)))
        moved.push(change.id);
  }
  return moved;
}

type State = {
  step: number;
  acted: Person[];
  previous: Snapshot | null;
  replies: string[];
};

let trials = 0;

export function storeModel(name: string, open: () => Promise<Harness>) {
  const store = host<App, Act, string, Snapshot>({
    open: async () => {
      const harness = await open();
      const trial = ++trials;
      const seat = (person: Person): Seat => ({
        id: `${trial}:${person}`,
        connections: 0,
        consents: 0,
        connection: null,
        consent: null,
        dead: [],
        sources: [],
      });
      const app: App = {
        harness,
        seats: { alice: seat("alice"), bob: seat("bob") },
        rows: 0,
        clock: 1_000,
        turn: Promise.resolve(),
      };
      for (const person of people) {
        const { id } = app.seats[person];
        await run(id, makeStore(harness.adapter).commit(owner, [addCategory("c0")]));
        await flip(app, { op: "connect", person, wait: 0 });
        await flip(app, { op: "grant", person, wait: 0 });
      }
      return app;
    },
    act: (app, action) => ("by" in action ? write(app, action) : flip(app, action)),
    observe: async (app) => ({
      alice: await read(app, app.seats.alice),
      bob: await read(app, app.seats.bob),
    }),
  });

  return test<Act, State, { store: typeof store }>({
    id: name,
    maxSteps: 14,
    concurrency: 2,
    hosts: { store },
    state: () => ({ step: 0, acted: [], previous: null, replies: [] }),
    cover: {
      "create written": 60,
      "create Duplicate": 20,
      "create GuardFailed": 10,
      "create YearLocked": 3,
      "edit written": 30,
      "lock written": 30,
      "undo written": 30,
    },

    choices(w): Choice<Act>[] {
      const rows = w.snapshots.store;
      const person = g.element(people);
      const by = g.element<"owner" | "agent">(["owner", "owner", "agent"]);
      const pace = g.tuple(g.int(0, 3), g.int(0, 3));
      const occurredAt = g.element([june, june, nextJune]);
      const switches = (op: Switch["op"], weight: number) =>
        generated<Act>(op, g.object({ op: g.constant(op), person, wait: g.int(0, 6) }), weight);
      const create = generated<Act>(
        "create",
        g.object({
          op: g.constant("create" as const),
          person,
          by: g.element<By>(["owner", "agent", "gmail", "gmail"]),
          pace,
          message: g.element(["m0", "m1", "m2", "m3", "m4"]),
          reference: g.element([null, null, null, "r0", "r1"]),
          occurredAt,
        }),
        8,
      );
      const choices: Choice<Act>[] = [
        create,
        generated<Act>(
          "recategorize",
          g.object({
            op: g.constant("recategorize" as const),
            person,
            by,
            pace,
            category: g.element([null, "c0"]),
          }),
          2,
        ),
        generated<Act>(
          "lock",
          g.object({
            op: g.constant("lock" as const),
            person,
            by,
            pace,
            year: g.element([2026, 2027]),
            locked: g.element([true, true, false]),
          }),
          4,
        ),
        switches("connect", 1),
        switches("disconnect", 1),
        switches("grant", 1),
        switches("revoke", 1),
      ];
      for (const name of people) {
        const ids = rows[name].transactions.map(({ id }) => id);
        const changes = rows[name].log.slice(-3).map(({ id }) => id as number);
        const base = { person: g.constant(name), by, pace };
        if (ids.length) {
          const id = g.element(ids);
          choices.push(
            generated<Act>(
              `edit-${name}`,
              g.object({
                ...base,
                op: g.constant("edit" as const),
                id,
                note: g.element(["a", "b"]),
              }),
              2,
            ),
            generated<Act>(
              `move-${name}`,
              g.object({ ...base, op: g.constant("move" as const), id, occurredAt }),
              1,
            ),
            generated<Act>(
              `delete-${name}`,
              g.object({ ...base, op: g.constant("delete" as const), id }),
              1,
            ),
          );
        }
        if (changes.length)
          choices.push(
            generated<Act>(
              `undo-${name}`,
              g.object({ ...base, op: g.constant("undo" as const), change: g.element(changes) }),
              2,
            ),
          );
      }
      return choices;
    },

    act(w, action) {
      if (w.state.step !== w.step) {
        w.state.step = w.step;
        w.state.acted = [];
        w.state.replies = [];
        w.state.previous = w.snapshots.store;
      }
      w.state.acted.push(action.person);
      w.hosts.store.send(action);
    },

    reply(w, sent, reply) {
      const action = sent.action as Act;
      assert(reply !== "StoreError", "no-store-error", `${action.op} hit a StoreError`);
      w.state.replies.push(`${action.op} ${String(reply)}`);
    },

    check(w) {
      for (const person of people) {
        const rows = w.snapshots.store[person] as Rows;
        expect(
          rows.log.map(({ id }) => id as number),
          "sequence-numbers-have-no-gaps-or-repeats",
        ).toEqual(rows.log.map((_, index) => index + 1));

        expect(stored(rows), "replaying-the-log-rebuilds-the-rows").toEqual(rebuilt(rows.log));

        if (w.state.previous && !w.state.acted.includes(person)) {
          const { dead: _now, ...now } = rows;
          const { dead: _then, ...then } = w.state.previous[person] as Rows;
          expect(now, "one-owner-never-changes-the-others-rows").toEqual(then);
        }

        expect(movedWhileLocked(rows.log), "a-locked-year-never-changes").toEqual([]);

        for (const { actor, head } of rows.dead)
          expect(
            rows.log.filter((change) => change.id > head && actorKey(change.actor) === actor),
            "nothing-lands-after-a-disconnect-or-revoke",
          ).toEqual([]);

        const messages = rows.sources.flatMap(({ source }) =>
          source.kind === "gmail" ? [source.messageId] : [],
        );
        expect(new Set(messages).size, "a-gmail-message-is-stored-once").toEqual(messages.length);
      }
      for (const reply of w.state.replies) w.collect(reply);
    },
  });
}
