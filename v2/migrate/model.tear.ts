// V1 writes its own record, through its own code and triggers. The migration runs at any
// point. Then V2 changes the result, and a rerun has to keep its hands off.
import { assert, choice, g, generated, host, test, type Choice } from "@anomaly/tear/mbt";
import { Effect, Equal } from "effect";
import { resolveCategories } from "../../domain/groupSuggestion";
import { payeeKey } from "../../domain/payee";
import { jakartaDate, summarizeMonth } from "../../domain/spendingRules";
import { appleFixtures } from "../../tests/fixtures/apple";
import { bcaQrisEmail } from "../../tests/fixtures/bca";
import { grabFixtures } from "../../tests/fixtures/grab";
import { readCategories } from "../../worker/category-book";
import { HttpError } from "../../worker/errors";
import { GroupChanges } from "../../worker/group-changes";
import { Ingestion } from "../../worker/ingestion";
import { Ledger } from "../../worker/ledger";
import { restorePolicy, updatePolicy } from "../../worker/spending-policy";
import { keyOf, makeStore } from "../core/commit.ts";
import { totalsByMonth } from "../core/flow.ts";
import { ChangeId, type Change, type ChangeEntry } from "../core/model.ts";
import { CurrentOwner } from "../core/services.ts";
import { makeD1 } from "../store/d1/adapter.ts";
import { checkMigration } from "./check.ts";
import { planDump } from "./plan.ts";
import { bindingQuery, readRaw } from "./read.ts";
import { openWorlds, type Worlds } from "./testing.ts";
import { decodeDump } from "./v1.ts";
import { snapshot, writePlans } from "./write.ts";

const people = ["alice", "bob"] as const;
type Who = (typeof people)[number];
const ownerId = (who: Who) => `owner-${who}`;

const names = [
  "Warung Rekaan",
  "Kopi Rekaan",
  "Toko Khayalan",
  "GRAB* A-FICT26BOOK0004",
  "Tabungan Rekaan",
];
const groupChoices = ["food", "bills", "own", "people", null] as const;
/** Both sides of a WIB month boundary, as BCA writes them. */
const dates = [
  "30 Jun 2026 23:59:59",
  "01 Jul 2026 00:00:00",
  "05 May 2026 10:00:00",
  "05 Jun 2026 10:00:00",
];
const amounts = [12_000, 33_000, 100_000, 300_000];

type Act =
  | { op: "qris"; who: Who; name: number; amount: number; at: number }
  | { op: "deposit"; who: Who; amount: number; at: number }
  | { op: "apple"; who: Who; fixture: number }
  | { op: "grabReceipt"; who: Who; fixture: number }
  | {
      op: "manual";
      who: Who;
      name: number;
      amount: number;
      direction: "debit" | "credit";
      currency: "IDR" | "USD" | "JPY";
      keep: "commit" | "draft" | "reject";
    }
  | { op: "group"; who: Who; name: number; group: (typeof groupChoices)[number] }
  | { op: "undoGroup"; who: Who; batch: number }
  | { op: "delete"; who: Who; row: number }
  | { op: "rule"; who: Who; alertIdr: number | null }
  | { op: "guess"; who: Who; name: number; group: "shopping" | "health"; sure: boolean }
  | { op: "end"; who: Who; row: number }
  | { op: "migrate" }
  | { op: "v2Edit"; who: Who; row: number }
  | { op: "v2Undo"; who: Who; change: number };

type Reply = {
  /** Names of the invariants this action broke. */
  readonly broken: ReadonlyArray<string>;
  readonly seen: ReadonlyArray<string>;
  readonly detail?: string;
};

type Snap = Record<Who, { rows: number; batches: number; v2Rows: number; v2Changes: number }>;

type App = {
  worlds: Worlds;
  clock: number;
  ids: number;
  mail: number;
  /** Owners with a V2 change. A rerun has to refuse them. */
  dirty: Set<string>;
};

const english = (amount: number) => amount.toLocaleString("en-US");

/** Runs V1 code with a clock and ids that replay. */
async function asV1<A>(app: App, use: () => Promise<A>): Promise<A> {
  const { now } = Date;
  const uuid = crypto.randomUUID;
  Date.now = () => app.clock;
  crypto.randomUUID = () =>
    `00000000-0000-4000-8000-${String(++app.ids).padStart(12, "0")}` as ReturnType<typeof uuid>;
  try {
    return await use();
  } finally {
    Date.now = now;
    crypto.randomUUID = uuid;
  }
}

const v1 = (app: App) => app.worlds.v1 as never;

const connectionOf = (who: Who) => `connection-${ownerId(who)}`;

async function receive(app: App, who: Who, email: Parameters<Ledger["receive"]>[0]) {
  await new Ledger(v1(app), ownerId(who)).receive(
    { ...email, gmailMessageId: `message-${++app.mail}` },
    connectionOf(who),
  );
}

const nth = async <Row>(app: App, sql: string, who: Who, index: number) => {
  const { results } = await app.worlds.v1.prepare(sql).bind(ownerId(who)).all<Row>();
  return results.length ? results[index % results.length]! : null;
};

const liveRows = `SELECT _id, counterparty, currency, occurredAt FROM liveTransactions
  WHERE userId = ?1 ORDER BY _creationTime, _id`;
const appliedBatches = `SELECT id FROM groupChangeBatches
  WHERE userId = ?1 AND status = 'applied' ORDER BY appliedVersion`;

async function writeV1(app: App, action: Exclude<Act, { op: "migrate" | "v2Edit" | "v2Undo" }>) {
  const { who } = action;
  const owner = ownerId(who);
  switch (action.op) {
    case "qris":
      return receive(app, who, {
        ...bcaQrisEmail,
        html: bcaQrisEmail.html
          .replace("Fable &amp; Fern &#x43;afe", names[action.name]!)
          .replace("IDR 42,750.25", `IDR ${english(action.amount)}.00`)
          .replace("03 Sep 2025 08:09:10", dates[action.at]!),
      });
    case "deposit":
      return receive(app, who, {
        ...bcaQrisEmail,
        subject: "Cash Deposit Successful",
        html: `<table>
          <tr><td>Status</td><td>:</td><td>Successful</td></tr>
          <tr><td>Transaction Date</td><td>:</td><td>${dates[action.at]}</td></tr>
          <tr><td>Transfer Type</td><td>:</td><td>Cardless - Deposit Cash</td></tr>
          <tr><td>Beneficiary Name</td><td>:</td><td>ALEX EXAMPLE</td></tr>
          <tr><td>Amount</td><td>:</td><td>IDR ${english(action.amount)}.00</td></tr>
        </table>`,
      });
    case "apple":
      // The same order twice shares one reference across two emails.
      return receive(app, who, appleFixtures[action.fixture]!.email);
    case "grabReceipt":
      return receive(app, who, grabFixtures[action.fixture]!.email);
    case "manual": {
      const ingestion = new Ingestion(v1(app), owner);
      const { draft } = await ingestion.createDraft({
        kind: "manual",
        amountMinor: action.amount * 100,
        currency: action.currency,
        direction: action.direction,
        counterparty: names[action.name]!,
        occurredDate: "2026-07-01",
        occurredTime: "00:00",
        notes: "Catatan rekaan",
      });
      if (action.keep === "commit")
        await ingestion.commitDraft(draft.id, { allowDuplicate: true, confirmDate: true });
      if (action.keep === "reject") await ingestion.rejectDraft(draft.id);
      return;
    }
    case "group":
      await new Ledger(v1(app), owner).setPayeeGroup({
        counterparty: names[action.name]!,
        group: action.group,
      });
      return;
    case "undoGroup": {
      const batch = await nth<{ id: string }>(app, appliedBatches, who, action.batch);
      if (batch) await new GroupChanges(v1(app), owner).undo(batch.id);
      return;
    }
    case "delete": {
      const row = await nth<{ _id: string }>(app, liveRows, who, action.row);
      if (row) await new Ledger(v1(app), owner).deleteTransaction(row._id);
      return;
    }
    case "rule": {
      const latest = await app.worlds.v1
        .prepare("SELECT MAX(revision) AS revision FROM ownerSpendingRules WHERE userId = ?1")
        .bind(owner)
        .first<{ revision: number | null }>();
      const revision = latest?.revision ?? 0;
      if (action.alertIdr === null) {
        if (revision) await restorePolicy(v1(app), owner, revision, "undo");
        return;
      }
      await updatePolicy(
        v1(app),
        { userId: owner, consentId: "consent-1", clientId: "client-contoh" },
        0,
        revision,
        {
          usualPercent: 3,
          usualIdr: 1000,
          abovePercent: 10,
          aboveIdr: 50_000,
          alertPercent: 50,
          alertIdr: action.alertIdr,
        },
      );
      return;
    }
    case "guess":
      // The model call is V1's only writer of this table, so the row goes in as it writes it.
      await app.worlds.v1
        .prepare(
          `INSERT INTO payeeAiGroups (userId, name, "group", suggestion, confidence, model, createdAt)
           VALUES (?1, ?2, ?3, ?4, 0.5, 'model-contoh', ?5)
           ON CONFLICT (userId, name) DO UPDATE SET "group" = excluded."group",
             suggestion = excluded.suggestion, createdAt = excluded.createdAt`,
        )
        .bind(
          owner,
          payeeKey(names[action.name]!),
          action.sure ? action.group : null,
          action.group,
          app.clock,
        )
        .run();
      return;
    case "end": {
      const row = await nth<{ counterparty: string; currency: string; occurredAt: number }>(
        app,
        `SELECT counterparty, currency, occurredAt FROM liveTransactions
         WHERE userId = ?1 AND direction = 'debit' ORDER BY _creationTime, _id`,
        who,
        action.row,
      );
      if (row)
        await new Ledger(v1(app), owner).endRepeatingPayment({
          counterparty: row.counterparty,
          currency: row.currency,
          lastPaidAt: row.occurredAt,
        });
    }
  }
}

const run = <A, E>(owner: string, effect: Effect.Effect<A, E, CurrentOwner>) =>
  Effect.runPromise(effect.pipe(Effect.provideService(CurrentOwner, { id: owner })));

const store = (app: App) => makeStore(makeD1(app.worlds.v2));

const log = async (app: App, owner: string) =>
  [...(await run(owner, store(app).changes({ limit: 500 }))).items].reverse();

const transactions = async (app: App, owner: string) =>
  (await run(owner, store(app).transactions({ includeDeleted: true, limit: 500 }))).items;

/** What V1's own reads show today, against what V2 holds. */
async function matchesLiveV1(app: App, owner: string) {
  const { results } = await app.worlds.v1
    .prepare("SELECT * FROM liveTransactions WHERE userId = ?1")
    .bind(owner)
    .all<{
      _id: string;
      amountMinor: number;
      currency: string;
      direction: "debit" | "credit";
      counterparty: string;
      payeeKey: string;
      occurredAt: number;
      incoming: number;
    }>();
  const rows = results.map(({ incoming, ...row }) => ({
    ...row,
    ...(incoming ? { incoming: true as const } : {}),
  }));
  const { payees, hints } = await readCategories(v1(app), owner);
  const { effective } = resolveCategories(rows, payees, hints);

  const v2 = await transactions(app, owner);
  const categories = new Map((await run(owner, store(app).categories())).map((c) => [c.id, c]));
  const payeeCategories = new Map(
    (await run(owner, store(app).payees({ limit: 500 }))).items.map((p) => [p.key, p.categoryId]),
  );
  const broken: string[] = [];
  const guessed = rows.some((row) => !payees.has(row.payeeKey) && hints.automatic.has(row.payeeKey));

  const byId = new Map(v2.map((row) => [row.id, row]));
  for (const row of rows) {
    const got = byId.get(row._id);
    const group = effective.get(row.payeeKey) ?? null;
    const shown = row.incoming && group !== "own" ? "income" : group;
    const held = got && (got.categoryOverrideId ?? payeeCategories.get(got.payeeKey) ?? null);
    if (held !== shown) broken.push("categories-match-v1");
  }

  const months = totalsByMonth(v2, { categories, payeeCategories }, "WIB");
  for (const month of new Set(rows.map((row) => jakartaDate(row.occurredAt).slice(0, 7)))) {
    const totals = months.get(month as never);
    const got = totals
      ? totals.spent - totals.refunds + totals.uncategorized.out - totals.uncategorized.in
      : 0;
    // What V1's Home would say for the month.
    if (summarizeMonth(rows, effective, month).spentMinor !== got)
      broken.push("month-spent-matches-v1");
  }
  return { broken, guessed };
}

const ofOwner = (rows: Record<string, string[]>, owners: ReadonlySet<string>) =>
  Object.fromEntries(
    Object.entries(rows).map(([table, list]) => [
      table,
      list.filter((row) => owners.has((JSON.parse(row) as { ownerId: string }).ownerId)),
    ]),
  );

async function migrate(app: App): Promise<Reply> {
  const { v1: from, v2 } = app.worlds;
  const dump = decodeDump(
    await readRaw(bindingQuery(from), { tokens: true, asOf: app.clock }),
  );
  const plans = planDump(dump);
  const broken: string[] = [];
  const seen: string[] = [];

  const before = await snapshot(v2);
  const { refused } = await writePlans(v2, plans);
  const after = await snapshot(v2);
  if (!Equal.equals([...refused].sort(), [...app.dirty].sort()))
    broken.push("rerun-after-v2-change-refuses");
  if (!Equal.equals(ofOwner(before, app.dirty), ofOwner(after, app.dirty)))
    broken.push("refused-rerun-writes-nothing");

  const owners = plans.map((plan) => plan.ownerId);
  const differences = (await checkMigration(dump, v2)).filter(
    ({ owner }) => !app.dirty.has(owners[owner - 1]!),
  );
  if (differences.length) broken.push("migration-checks-clean");

  await writePlans(v2, plans);
  if (!Equal.equals(await snapshot(v2), after)) broken.push("rerun-changes-nothing");

  for (const owner of owners) {
    if (app.dirty.has(owner)) continue;
    const live = await matchesLiveV1(app, owner);
    broken.push(...live.broken);
    if (live.guessed) seen.push("confident guess");
  }

  seen.push(refused.length ? "migrate refused" : "migrate clean");
  if (plans.some((plan) => plan.transactions.some((row) => row.pendingReason === "draft")))
    seen.push("open draft");
  if (plans.some((plan) => plan.changes.length)) seen.push("history");
  if (
    dump.tables.inboundEmails.length >
    dump.tables.transactions.filter((row) => row.emailId !== null).length +
      dump.tables.grabReceipts.length
  )
    seen.push("shared reference");
  return {
    broken,
    seen,
    ...(broken.length ? { detail: JSON.stringify(differences).slice(0, 2_000) } : {}),
  };
}

async function v2Edit(app: App, action: { who: Who; row: number }): Promise<Reply> {
  const owner = ownerId(action.who);
  const rows = await transactions(app, owner);
  if (!rows.length) return { broken: [], seen: [] };
  const row = rows[action.row % rows.length]!;
  const change = await run(
    owner,
    store(app).commit({ kind: "owner" }, [
      { op: "set", entity: "transaction", id: row.id, set: { note: `Dari V2 ${app.clock}` } },
    ]),
  );
  if (change !== null) app.dirty.add(owner);
  return { broken: [], seen: ["v2 edit"] };
}

const sameRow = (a: ChangeEntry, b: ChangeEntry) =>
  a.entity === b.entity && Equal.equals(keyOf(a.entity, a.after), keyOf(b.entity, b.after));

type Rows = Awaited<ReturnType<typeof transactions>>;

async function restored(app: App, owner: string, change: Change, held: Rows) {
  const rows = await transactions(app, owner);
  const payees = (await run(owner, store(app).payees({ limit: 500 }))).items;
  const settings = await run(owner, store(app).settings());
  return change.entries.every(({ entity, before, after }) => {
    if (before === null) return true;
    if (entity === "settings") return Equal.equals(settings, before);
    if (entity === "transaction") {
      const got = rows.find((row) => row.id === after.id);
      // Undoing a delete brings back that row and alters nothing else on it.
      const was = held.find((row) => row.id === after.id)!;
      const undeleted = "deletedAt" in before && before.deletedAt === null && was.deletedAt !== null;
      return (
        Equal.equals(got, before) &&
        (!undeleted || Equal.equals(got, { ...was, deletedAt: null }))
      );
    }
    if (entity !== "payee") return true;
    return Equal.equals(
      payees.find((row) => row.key === after.key) ?? {
        key: after.key,
        categoryId: null,
        suggestedCategoryId: null,
      },
      before,
    );
  });
}

async function v2Undo(app: App, action: { who: Who; change: number }): Promise<Reply> {
  const owner = ownerId(action.who);
  const changes = await log(app, owner);
  if (!changes.length) return { broken: [], seen: [] };
  const change = changes[action.change % changes.length]!;
  const later = changes.some(
    (other) =>
      other.id > change.id &&
      other.entries.some((next) => change.entries.some((entry) => sameRow(entry, next))),
  );
  const held = await transactions(app, owner);
  const outcome = await run(
    owner,
    store(app)
      .undo({ kind: "owner" }, ChangeId.make(change.id))
      .pipe(
        Effect.as("undone" as const),
        Effect.catch((error) => Effect.succeed(error._tag)),
      ),
  );
  const broken: string[] = [];
  if (outcome !== (later ? "Conflict" : "undone")) broken.push("undo-restores-or-conflicts");
  if (outcome === "undone") {
    app.dirty.add(owner);
    if (!(await restored(app, owner, change, held))) broken.push("undo-restores-or-conflicts");
  }
  return {
    broken,
    seen: [`undo ${outcome}`],
    ...(broken.length ? { detail: `${outcome} for change ${change.id}` } : {}),
  };
}

// One workerd for the whole run. Each trial empties both databases.
let database: Promise<Worlds> | undefined;

const migration = host<App, Act, Reply, Snap>({
  open: async () => {
    const worlds = await (database ??= openWorlds());
    await worlds.clearV1();
    await worlds.clearV2();
    for (const who of people) {
      await worlds.v1
        .prepare(
          `INSERT INTO gmailConnections
             (userId, id, emailAddress, sources, days, consentFrom, tokens, syncedThrough)
           VALUES (?1, ?2, 'kotak@contoh.test', '["bca"]', 30, 0, 'sealed', 0)`,
        )
        .bind(ownerId(who), connectionOf(who))
        .run();
      await worlds.v1
        .prepare(
          `INSERT INTO mcpGrants (userId, consentId, clientId, access, createdAt, allowRules)
           VALUES (?1, 'consent-1', 'client-contoh', 'write', 1, 1)`,
        )
        .bind(ownerId(who))
        .run();
    }
    return {
      worlds,
      clock: Date.parse("2026-07-02T12:00:00+07:00"),
      ids: 0,
      mail: 0,
      dirty: new Set<string>(),
    };
  },
  act: async (app, action) => {
    app.clock += 60_000;
    if (action.op === "migrate") return migrate(app);
    if (action.op === "v2Edit") return v2Edit(app, action);
    if (action.op === "v2Undo") return v2Undo(app, action);
    try {
      await asV1(app, () => writeV1(app, action));
      return { broken: [], seen: [] };
    } catch (error) {
      // V1 refuses some requests, such as a Group that would not change.
      if (error instanceof HttpError) return { broken: [], seen: [] };
      throw error;
    }
  },
  observe: async (app) => {
    const read = async (who: Who) => {
      const owner = ownerId(who);
      const count = async (db: Worlds["v1"], sql: string) =>
        (await db.prepare(sql).bind(owner).first<{ n: number }>())!.n;
      return {
        rows: await count(
          app.worlds.v1,
          "SELECT count(*) AS n FROM transactions WHERE userId = ?1",
        ),
        batches: await count(
          app.worlds.v1,
          "SELECT count(*) AS n FROM groupChangeBatches WHERE userId = ?1 AND status = 'applied'",
        ),
        v2Rows: await count(
          app.worlds.v2,
          "SELECT count(*) AS n FROM transactions WHERE ownerId = ?1",
        ),
        v2Changes: await count(
          app.worlds.v2,
          "SELECT count(*) AS n FROM changes WHERE ownerId = ?1",
        ),
      };
    };
    return { alice: await read("alice"), bob: await read("bob") };
  },
});

type State = { seen: string[] };

export default test<Act, State, { migration: typeof migration }>({
  id: "v1-to-v2",
  maxSteps: 18,
  hosts: { migration },
  state: () => ({ seen: [] }),
  cover: {
    "migrate clean": 30,
    "migrate refused": 3,
    "open draft": 3,
    history: 10,
    "shared reference": 3,
    "confident guess": 3,
    "undo undone": 3,
    "undo Conflict": 0,
  },

  choices(w): Choice<Act>[] {
    const snap = w.snapshots.migration;
    // Alice does most of the writing, so her rows meet each other.
    const who = g.element<Who>(["alice", "alice", "alice", "bob"]);
    const name = g.int(0, names.length - 1);
    const amount = g.element(amounts);
    const at = g.int(0, dates.length - 1);
    const row = g.int(0, 7);
    const list: Choice<Act>[] = [
      generated<Act>(
        "qris",
        g.object({ op: g.constant("qris"), who, name, amount, at }),
        4,
      ),
      generated<Act>("deposit", g.object({ op: g.constant("deposit"), who, amount, at }), 1),
      generated<Act>(
        "apple",
        g.object({ op: g.constant("apple"), who, fixture: g.int(0, 1) }),
        5,
      ),
      generated<Act>(
        "grabReceipt",
        g.object({ op: g.constant("grabReceipt"), who, fixture: g.int(0, 2) }),
        1,
      ),
      generated<Act>(
        "manual",
        g.object({
          op: g.constant("manual"),
          who,
          name,
          amount,
          direction: g.element(["debit", "credit"] as const),
          currency: g.element(["IDR", "IDR", "USD", "JPY"] as const),
          keep: g.element(["commit", "commit", "draft", "reject"] as const),
        }),
        3,
      ),
      generated<Act>(
        "group",
        g.object({ op: g.constant("group"), who, name, group: g.element(groupChoices) }),
        3,
      ),
      generated<Act>(
        "rule",
        g.object({
          op: g.constant("rule"),
          who,
          alertIdr: g.element([250_000, 500_000, 750_000, null]),
        }),
        1,
      ),
      generated<Act>(
        "guess",
        g.object({
          op: g.constant("guess"),
          who,
          // Mostly the two names no keyword covers, where a guess changes what V1 shows.
          name: g.element([2, 4, 2, 4, 0]),
          group: g.element(["shopping", "health"] as const),
          sure: g.element([true, true, false]),
        }),
        5,
      ),
      // Once V2 holds rows, run again more often: reruns are where a refusal can happen.
      choice<Act>({ op: "migrate" }, snap.alice.v2Rows || snap.bob.v2Rows ? 6 : 3),
    ];
    for (const person of people) {
      const own = snap[person];
      const of = g.constant(person);
      if (own.rows) {
        list.push(
          generated<Act>("delete", g.object({ op: g.constant("delete"), who: of, row }), 1),
          generated<Act>("end", g.object({ op: g.constant("end"), who: of, row }), 1),
        );
      }
      if (own.batches)
        list.push(
          generated<Act>(
            "undoGroup",
            g.object({ op: g.constant("undoGroup"), who: of, batch: g.int(0, 4) }),
            1,
          ),
        );
      if (own.v2Rows)
        list.push(
          generated<Act>("v2Edit", g.object({ op: g.constant("v2Edit"), who: of, row }), 3),
        );
      if (own.v2Changes)
        list.push(
          generated<Act>(
            "v2Undo",
            // Few numbers, so a change is often undone twice.
            g.object({ op: g.constant("v2Undo"), who: of, change: g.element([0, 0, 1, 2, 5]) }),
            7,
          ),
        );
    }
    return list;
  },

  act(w, action) {
    w.hosts.migration.send(action);
  },

  reply(w, _sent, reply) {
    const { broken, seen, detail = "" } = reply as Reply;
    for (const invariant of [
      "migration-checks-clean",
      "categories-match-v1",
      "month-spent-matches-v1",
      "rerun-changes-nothing",
      "rerun-after-v2-change-refuses",
      "refused-rerun-writes-nothing",
      "undo-restores-or-conflicts",
    ])
      assert(!broken.includes(invariant), invariant, detail);
    w.state.seen = [...seen];
  },

  check(w) {
    for (const tag of w.state.seen) w.collect(tag);
  },
});
