import { Clock, Effect, Equal, Result, Schema } from "effect";
import { taxYear } from "./calendar.ts";
import {
  ChangeId,
  Minor,
  type Account,
  type Actor,
  type Category,
  type Change,
  type ChangeEntry,
  type EditableTransaction,
  type Entity,
  type Payee,
  type Row,
  type SeriesKey,
  Settings,
  type SourceRecord,
  type Transaction,
} from "./model.ts";
import { defaultSenders } from "./senders.ts";
import type { Adapter, CurrentOwner, Reads, Writes } from "./services.ts";

export type Edit =
  | { op: "create"; entity: "source"; row: SourceRecord }
  | { op: "create"; entity: "transaction"; row: Transaction }
  | { op: "create"; entity: "category"; row: Category }
  | { op: "create"; entity: "account"; row: Account }
  | { op: "set"; entity: "transaction"; id: string; set: Partial<EditableTransaction> }
  | { op: "set"; entity: "category"; id: string; set: Partial<Omit<Category, "id">> }
  | { op: "set"; entity: "account"; id: string; set: Partial<Omit<Account, "id">> }
  | { op: "set"; entity: "payee"; key: string; set: Partial<Omit<Payee, "key">> }
  | {
      op: "set";
      entity: "balance";
      accountId: string;
      year: number;
      set: { amount: Minor | null };
    }
  | { op: "set"; entity: "dismissal"; series: SeriesKey; set: { endedAt: number | null } }
  | { op: "set"; entity: "taxYear"; year: number; set: { lockedAt: number | null } }
  | { op: "set"; entity: "settings"; set: Partial<Settings> };

export type Guard = {
  readonly gmailConnectionId?: string;
  /** The change number the edits were planned against. A later one is a `Conflict` at once. */
  readonly head?: number;
};

export class YearLocked extends Schema.TaggedError<YearLocked>()("YearLocked", {
  year: Schema.Int,
}) {}
export class YearHasPending extends Schema.TaggedError<YearHasPending>()("YearHasPending", {
  year: Schema.Int,
}) {}
export class Conflict extends Schema.TaggedError<Conflict>()("Conflict", {
  /** The later change that blocks an undo. Null when the retries ran out or the head moved. */
  change: Schema.NullOr(ChangeId),
}) {}
export class Duplicate extends Schema.TaggedError<Duplicate>()("Duplicate", {
  entity: Schema.String,
  id: Schema.String,
}) {}
export class NotFound extends Schema.TaggedError<NotFound>()("NotFound", {
  entity: Schema.String,
  id: Schema.String,
}) {}
export class GuardFailed extends Schema.TaggedError<GuardFailed>()("GuardFailed", {}) {}
export class StoreError extends Schema.TaggedError<StoreError>()("StoreError", {
  operation: Schema.String,
  detail: Schema.String,
}) {}

export type CommitError =
  YearLocked | YearHasPending | Conflict | Duplicate | NotFound | GuardFailed | StoreError;

export type Key = ReadonlyArray<string | number>;
export type RowRef = { readonly entity: Entity; readonly key: Key };
export type StoredRow = { [E in Entity]: { readonly entity: E; readonly row: Row<E> } }[Entity];

export type LoadRequest = {
  readonly keys: ReadonlyArray<RowRef>;
  /** Rows that hold one of these unique values, whatever their key. */
  readonly uniques: ReadonlyArray<{ readonly entity: Entity; readonly value: Key }>;
  readonly all: ReadonlyArray<Entity>;
  /** Every pending transaction that is not deleted. */
  readonly pending: boolean;
  readonly change: ChangeId | null;
  /** Asks for a change after `since` that touched one of these rows. */
  readonly touched: { readonly since: ChangeId; readonly rows: ReadonlyArray<RowRef> } | null;
};

export type Loaded = {
  readonly head: number;
  readonly rows: ReadonlyArray<StoredRow>;
  readonly change: Change | null;
  readonly later: ChangeId | null;
};

export type Append = {
  readonly seq: ChangeId;
  readonly actor: Actor;
  readonly at: number;
  readonly undoes: ChangeId | null;
  readonly entries: ReadonlyArray<ChangeEntry>;
  /** Each non-null value must still be live inside the write. */
  readonly guard: {
    readonly gmailConnectionId: string | null;
    readonly consentId: string | null;
  };
};

export type AppendOutcome = "written" | "seqTaken" | "guardFailed";

export type Port = {
  /** One consistent snapshot: `head` and the rows come from the same read. */
  readonly load: (request: LoadRequest) => Effect.Effect<Loaded, StoreError, CurrentOwner>;
  /** Writes the change, its entries and each entry's `after` row, or nothing. */
  readonly append: (write: Append) => Effect.Effect<AppendOutcome, StoreError, CurrentOwner>;
};

type Fields = Readonly<Record<string, unknown>>;

type Spec<E extends Entity> = {
  readonly key: ReadonlyArray<keyof Row<E> & string>;
  /** The fields of a row nobody has set. Null when a row must be created. */
  readonly blank: Partial<Row<E>> | null;
  readonly tombstone: (row: Row<E>, now: number) => Row<E>;
  readonly unique: (row: Row<E>) => Key | null;
  readonly refs: Partial<Record<keyof Row<E> & string, "source" | "category" | "account">>;
};

export const defaultSettings: Settings = {
  zone: "WIB",
  transferCheckMinIdr: Minor.make(25_000_000),
  ownerNames: [],
  senders: defaultSenders,
};

const keep = <A>(row: A) => row;
const none = () => null;
const archive = <A extends { readonly archivedAt: number | null }>(row: A, now: number): A => ({
  ...row,
  archivedAt: row.archivedAt ?? now,
});

export const entities: { readonly [E in Entity]: Spec<E> } = {
  source: {
    key: ["id"],
    blank: null,
    tombstone: keep,
    unique: ({ source }) => (source.kind === "gmail" ? [source.mailbox, source.messageId] : null),
    refs: {},
  },
  transaction: {
    key: ["id"],
    blank: null,
    tombstone: (row, now) => ({ ...row, deletedAt: row.deletedAt ?? now }),
    unique: none,
    refs: {
      sourceId: "source",
      alsoSourceIds: "source",
      categoryOverrideId: "category",
      accountId: "account",
    },
  },
  category: { key: ["id"], blank: null, tombstone: archive, unique: none, refs: {} },
  account: { key: ["id"], blank: null, tombstone: archive, unique: none, refs: {} },
  payee: {
    key: ["key"],
    blank: { categoryId: null, suggestedCategoryId: null },
    tombstone: keep,
    unique: none,
    refs: { categoryId: "category", suggestedCategoryId: "category" },
  },
  balance: {
    key: ["accountId", "year"],
    blank: { amount: null },
    tombstone: keep,
    unique: none,
    refs: { accountId: "account" },
  },
  dismissal: {
    key: ["payeeKey", "currency", "direction", "amount"],
    blank: { endedAt: null },
    tombstone: keep,
    unique: none,
    refs: {},
  },
  taxYear: { key: ["year"], blank: { lockedAt: null }, tombstone: keep, unique: none, refs: {} },
  settings: { key: [], blank: defaultSettings, tombstone: keep, unique: none, refs: {} },
};

type AnySpec = {
  readonly key: ReadonlyArray<string>;
  readonly blank: Fields | null;
  readonly tombstone: (row: Fields, now: number) => Fields;
  readonly unique: (row: Fields) => Key | null;
  readonly refs: Readonly<Record<string, Entity>>;
};

const specOf = (entity: Entity) => entities[entity] as unknown as AnySpec;

export const keyOf = (entity: Entity, row: object): Key =>
  specOf(entity).key.map((field) => (row as Fields)[field] as string | number);

export const rowId = (entity: Entity, key: Key) => JSON.stringify([entity, ...key]);

/** The ids a field points at, whether it holds one or a list. */
const idsIn = (value: unknown): ReadonlyArray<string> =>
  typeof value === "string" ? [value] : Array.isArray(value) ? (value as string[]) : [];

type Step = {
  readonly kind: "create" | "set" | "restore" | "tombstone";
  readonly entity: Entity;
  readonly identity: Fields;
  readonly fields: Fields;
};

const identityOf = (entity: Entity, from: object): Fields =>
  Object.fromEntries(specOf(entity).key.map((field) => [field, (from as Fields)[field]]));

function stepOf(edit: Edit): Step {
  const { entity } = edit;
  if (edit.op === "create")
    return { kind: "create", entity, identity: identityOf(entity, edit.row), fields: edit.row };
  const named = edit.entity === "dismissal" ? edit.series : edit;
  return { kind: "set", entity, identity: identityOf(entity, named), fields: edit.set };
}

const undoSteps = (change: Change): Step[] =>
  change.entries.map(({ entity, before, after }) => ({
    kind: before === null ? "tombstone" : "restore",
    entity,
    identity: identityOf(entity, after),
    fields: before ?? {},
  }));

const emptyRequest: LoadRequest = {
  keys: [],
  uniques: [],
  all: [],
  pending: false,
  change: null,
  touched: null,
};

function requestFor(steps: ReadonlyArray<Step>): LoadRequest {
  const keys: RowRef[] = [];
  const uniques: Array<LoadRequest["uniques"][number]> = [];
  let pending = false;
  for (const { kind, entity, identity, fields } of steps) {
    const spec = specOf(entity);
    keys.push({ entity, key: keyOf(entity, identity) });
    const written: Fields = { ...identity, ...fields };
    for (const [field, target] of Object.entries(spec.refs)) {
      for (const id of idsIn(written[field])) keys.push({ entity: target, key: [id] });
    }
    const unique = kind === "create" ? spec.unique(fields) : null;
    if (unique) uniques.push({ entity, value: unique });
    if (entity === "taxYear" && typeof fields["lockedAt"] === "number") pending = true;
  }
  return { ...emptyRequest, keys, uniques, pending, all: ["taxYear", "settings"] };
}

type Slot = { readonly entity: Entity; readonly before: Fields | null; current: Fields };

function settle(
  rows: ReadonlyArray<StoredRow>,
  steps: ReadonlyArray<Step>,
  now: number,
): Result.Result<ReadonlyArray<ChangeEntry>, CommitError> {
  const slots = new Map<string, Slot>();
  const holders = new Map<string, string>();
  const hold = (entity: Entity, row: Fields) => {
    const unique = specOf(entity).unique(row);
    if (unique) holders.set(rowId(entity, unique), String(row["id"]));
  };
  for (const { entity, row } of rows) {
    slots.set(rowId(entity, keyOf(entity, row)), { entity, before: row, current: row });
    hold(entity, row);
  }

  const touched = new Set<string>();
  for (const { kind, entity, identity, fields } of steps) {
    const spec = specOf(entity);
    const key = keyOf(entity, identity);
    const id = rowId(entity, key);
    const slot = slots.get(id);
    const blank = spec.blank && { ...identity, ...spec.blank };
    const found = slot?.current ?? blank;
    let next: Fields;
    if (kind === "create") {
      const unique = spec.unique(fields);
      const holder = unique ? holders.get(rowId(entity, unique)) : undefined;
      if (holder !== undefined) return Result.fail(new Duplicate({ entity, id: holder }));
      if (slot) return Result.fail(new Duplicate({ entity, id: key.join("/") }));
      next = fields;
      hold(entity, fields);
    } else {
      if (!found) return Result.fail(new NotFound({ entity, id: key.join("/") }));
      next =
        kind === "set"
          ? { ...found, ...fields, ...identity }
          : kind === "restore"
            ? fields
            : spec.tombstone(found, now);
    }
    if (slot) slot.current = next;
    else slots.set(id, { entity, before: blank, current: next });
    touched.add(id);
  }

  const changed = [...touched]
    .map((id) => slots.get(id)!)
    .filter(({ before, current }) => !Equal.equals(before, current));
  // Reads decode settings with the model, so a row it rejects could never be read again.
  // The caller checks input first: this is a fault in the caller, not an answer to show.
  if (changed.some((slot) => slot.entity === "settings" && !Schema.is(Settings)(slot.current)))
    throw new Error("the model rejects these settings");
  const broken = brokenRule(slots, changed);
  if (broken) return Result.fail(broken);
  return Result.succeed(
    changed.map(
      ({ entity, before, current }) => ({ entity, before, after: current }) as ChangeEntry,
    ),
  );
}

function brokenRule(
  slots: ReadonlyMap<string, Slot>,
  changed: ReadonlyArray<Slot>,
): CommitError | null {
  const settings = slots.get(rowId("settings", []));
  const zoneBefore = ((settings?.before ?? defaultSettings) as Settings).zone;
  const zone = ((settings?.current ?? defaultSettings) as Settings).zone;
  const locked = (side: "before" | "current") =>
    new Set(
      [...slots.values()]
        .filter((slot) => slot.entity === "taxYear" && typeof slot[side]?.["lockedAt"] === "number")
        .map((slot) => slot.current["year"] as number),
    );
  const before = locked("before");
  const after = locked("current");

  // A year locked on both sides of the commit is closed: nothing dated in it may move.
  const closed = new Set([...after].filter((year) => before.has(year)));
  if (zone !== zoneBefore && closed.size)
    return new YearLocked({ year: Math.min(...closed) });

  const closedYearOf = (row: Fields | null) => {
    if (row === null) return null;
    const year = taxYear(row["occurredAt"] as number, zone);
    return closed.has(year) ? year : null;
  };
  // The mail behind a row may grow in a closed year, since no money moves.
  const onlySources = ({ before, current }: Slot) =>
    before !== null &&
    Object.keys({ ...before, ...current }).every(
      (field) => field === "alsoSourceIds" || Equal.equals(before[field], current[field]),
    );
  for (const slot of changed) {
    const year =
      slot.entity === "transaction"
        ? onlySources(slot)
          ? null
          : (closedYearOf(slot.before) ?? closedYearOf(slot.current))
        : slot.entity === "balance" && closed.has(slot.current["year"] as number)
          ? (slot.current["year"] as number)
          : null;
    if (year !== null) return new YearLocked({ year });
    const { key, refs } = specOf(slot.entity);
    for (const [field, target] of Object.entries(refs)) {
      // A reference already stored still resolves, since rows never vanish. A blank row's key is not stored.
      const stored = key.includes(field) ? [] : idsIn(slot.before?.[field]);
      const missing = idsIn(slot.current[field]).find(
        (id) => !stored.includes(id) && !slots.has(rowId(target, [id])),
      );
      if (missing !== undefined) return new NotFound({ entity: target, id: missing });
    }
  }

  const locking = new Set([...after].filter((year) => !before.has(year)));
  if (!locking.size) return null;
  const waiting = [...slots.values()]
    .filter(
      ({ entity, current }) =>
        entity === "transaction" &&
        current["status"] === "pending" &&
        current["deletedAt"] === null,
    )
    .map(({ current }) => taxYear(current["occurredAt"] as number, zone))
    .filter((year) => locking.has(year));
  return waiting.length ? new YearHasPending({ year: Math.min(...waiting) }) : null;
}

export const planCommit = (
  rows: ReadonlyArray<StoredRow>,
  edits: ReadonlyArray<Edit>,
  now: number,
) => settle(rows, edits.map(stepOf), now);

export const planUndo = (rows: ReadonlyArray<StoredRow>, change: Change, now: number) =>
  settle(rows, undoSteps(change), now);

const attempts = 5;

export function makeCommit(port: Port): Writes {
  const land = (
    actor: Actor,
    guard: Guard | undefined,
    undoes: ChangeId | null,
    request: LoadRequest,
    plan: (loaded: Loaded, now: number) => ReturnType<typeof planCommit>,
  ) =>
    Effect.gen(function* () {
      for (let attempt = 0; attempt < attempts; attempt++) {
        const now = yield* Clock.currentTimeMillis;
        const loaded = yield* port.load(request);
        if (guard?.head !== undefined && loaded.head !== guard.head)
          return yield* new Conflict({ change: null });
        const planned = plan(loaded, now);
        if (Result.isFailure(planned)) return yield* Effect.fail(planned.failure);
        if (!planned.success.length) return null;
        const seq = ChangeId.make(loaded.head + 1);
        const outcome = yield* port.append({
          seq,
          actor,
          at: now,
          undoes,
          entries: planned.success,
          guard: {
            gmailConnectionId: guard?.gmailConnectionId ?? null,
            consentId: actor.kind === "agent" ? actor.consentId : null,
          },
        });
        if (outcome === "written") return seq;
        if (outcome === "guardFailed") return yield* new GuardFailed();
        // The number is taken, so a pinned head has moved. Say so without reading it again.
        if (guard?.head !== undefined) return yield* new Conflict({ change: null });
      }
      return yield* new Conflict({ change: null });
    });

  return {
    commit: (actor, edits, guard) =>
      land(actor, guard, null, requestFor(edits.map(stepOf)), (loaded, now) =>
        planCommit(loaded.rows, edits, now),
      ),
    undo: (actor, id) =>
      Effect.gen(function* () {
        // Entries never change, so this read needs no lock.
        const { change } = yield* port.load({ ...emptyRequest, change: id });
        if (!change) return yield* new NotFound({ entity: "change", id: String(id) });
        const steps = undoSteps(change);
        const rows = steps.map(({ entity, identity }) => ({
          entity,
          key: keyOf(entity, identity),
        }));
        const request = { ...requestFor(steps), touched: { since: id, rows } };
        return yield* land(actor, undefined, id, request, (loaded, now) =>
          loaded.later === null
            ? planUndo(loaded.rows, change, now)
            : Result.fail(new Conflict({ change: loaded.later })),
        );
      }),
  };
}

export function makeStore({ load, append, ...reads }: Adapter): Reads & Writes {
  return { ...reads, ...makeCommit({ load, append }) };
}
