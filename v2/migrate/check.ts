// Compares a V2 D1 with the V1 rows it came from. The V1 side runs V1's own code, the V2
// side reads through the Store. Nothing here reads a plan.
import type { D1Database } from "@cloudflare/workers-types";
import { Effect, Equal } from "effect";
import { emailSources } from "../../domain/gmail";
import { groups } from "../../domain/groups";
import { resolveCategories } from "../../domain/groupSuggestion";
import { payeeKey } from "../../domain/payee";
import { groupLabels } from "../../domain/reportText";
import { defaultPolicy } from "../../domain/spendingPolicy";
import { jakartaDate, spentMinor } from "../../domain/spendingRules";
import { categoryBook } from "../../worker/category-book";
import { defaultSettings, keyOf, rowId, type StoreError } from "../core/commit.ts";
import { totalsByDate } from "../core/flow.ts";
import type {
  Change,
  ChangeEntry,
  Payee,
  Sender,
  SourceRecord,
  Transaction,
} from "../core/model.ts";
import { CurrentOwner, type Page, type PageQuery, type TxCursor } from "../core/services.ts";
import { makeD1 } from "../store/d1/adapter.ts";
import { makeD1Mailboxes } from "../store/d1/mailboxes.ts";
import { v1Scale } from "./money.ts";
import { ownerIds, ownerRows, type V1Owner } from "./plan.ts";
import { categoryRows, tripLabel, type Row, type V1Dump } from "./v1.ts";

export type Difference = {
  readonly rule: string;
  /** The Owner's place in the sorted list of ids, from 1. Zero for none. */
  readonly owner: number;
  readonly month?: string;
  count: number;
  /** Quotes the Owner's data, so it goes to the report file only. */
  readonly detail: unknown[];
};

type Note = (rule: string, detail: unknown, month?: string) => void;

type Store = ReturnType<typeof makeD1>;

async function ownerReads(db: D1Database, ownerId: string) {
  const store: Store = makeD1(db);
  const run = <A>(effect: Effect.Effect<A, StoreError, CurrentOwner>) =>
    Effect.runPromise(effect.pipe(Effect.provideService(CurrentOwner, { id: ownerId })));
  const all = async <Item, Cursor>(
    read: (
      query: PageQuery<Cursor>,
    ) => Effect.Effect<Page<Item, Cursor>, StoreError, CurrentOwner>,
  ) => {
    const items: Item[] = [];
    let after: Cursor | undefined;
    do {
      const query: PageQuery<Cursor> = { limit: 500, ...(after === undefined ? {} : { after }) };
      const page = await run(read(query));
      items.push(...page.items);
      after = page.next ?? undefined;
    } while (after !== undefined);
    return items;
  };
  const sql = async (statement: string) =>
    (await db.prepare(statement).bind(ownerId).all<Record<string, unknown>>()).results;

  // The Store has no list of sources and no read for the last three.
  const sourceIds = (await sql("SELECT id FROM sources WHERE ownerId = ?1")).map(
    (row) => row["id"] as string,
  );
  const sources = new Map<string, SourceRecord | null>();
  for (let start = 0; start < sourceIds.length; start += 25) {
    const ids = sourceIds.slice(start, start + 25);
    const rows = await Promise.all(ids.map((id) => run(store.source(id))));
    ids.forEach((id, index) => sources.set(id, rows[index]!));
  }

  return {
    transactions: await all((query: PageQuery<TxCursor>) =>
      store.transactions({ ...query, includeDeleted: true }),
    ),
    payees: await all(store.payees),
    changes: (await all(store.changes)).reverse(),
    categories: await run(store.categories()),
    dismissals: await run(store.dismissals()),
    settings: await run(store.settings()),
    sources,
    gmail: await sql("SELECT * FROM gmailConnections WHERE ownerId = ?1"),
    // Null as well when the row does not decode, which the check below reports.
    mailbox: await run(makeD1Mailboxes(db).find()).catch(() => null),
    grants: await sql("SELECT * FROM mcpGrants WHERE ownerId = ?1"),
    analytics: await sql("SELECT * FROM ownerAnalytics WHERE ownerId = ?1"),
  };
}

type V2 = Awaited<ReturnType<typeof ownerReads>>;

/** What V1 shows today, computed by V1. */
function v1Shown(v1: V1Owner) {
  const { payees, hints } = categoryBook(categoryRows(v1.payees, v1.payeeAiGroups));
  const names = new Set([
    ...v1.transactions.map(({ counterparty }) => payeeKey(counterparty)),
    ...v1.payees.map(({ name }) => name),
    ...v1.payeeAiGroups.map(({ name }) => name),
    ...v1.groupChangeBatches.flatMap(({ changes }) => changes.map((change) => change.payeeKey)),
  ]);
  const { effective, suggestions } = resolveCategories(
    Array.from(names, (counterparty) => ({ counterparty })),
    payees,
    hints,
  );
  return { names, effective, suggestions };
}

type Shown = ReturnType<typeof v1Shown>;

const openDrafts = (v1: V1Owner) =>
  v1.ingestionSources.filter((row) => row.status === "draft" && row.expiresAt > v1.asOf);

const v1Money = ({ money }: Pick<Transaction, "money">) => ({
  amountMinor: money.amount * v1Scale(money.currency),
  currency: money.currency,
});

function monthly(v1: V1Owner, v2: V2, shown: Shown, note: Note) {
  const day = new Map<string, number>();
  const month = new Map<string, number>();
  const add = (map: Map<string, number>, key: string, amount: number) =>
    map.set(key, (map.get(key) ?? 0) + amount);
  for (const row of v1.transactions) {
    if (row.deletedAt !== null) continue;
    const spent = spentMinor({
      amountMinor: row.amountMinor,
      currency: row.currency,
      direction: row.direction,
      ...(row.incoming === 1 ? { incoming: true as const } : {}),
      group: shown.effective.get(payeeKey(row.counterparty)) ?? null,
    });
    add(month, jakartaDate(row.occurredAt).slice(0, 7), spent);
    add(day, jakartaDate(row.occurredAt), spent);
  }

  const lookup = {
    categories: new Map(v2.categories.map((entry) => [entry.id, entry])),
    payeeCategories: new Map(v2.payees.map((row) => [row.key, row.categoryId])),
  };
  const v2Day = new Map<string, number>();
  const v2Month = new Map<string, number>();
  for (const [date, totals] of totalsByDate(v2.transactions, lookup, "WIB")) {
    const spent =
      totals.spent - totals.refunds + totals.uncategorized.out - totals.uncategorized.in;
    add(v2Day, date, spent);
    add(v2Month, date.slice(0, 7), spent);
  }

  const differing = (a: Map<string, number>, b: Map<string, number>) =>
    [...new Set([...a.keys(), ...b.keys()])]
      .filter((key) => (a.get(key) ?? 0) !== (b.get(key) ?? 0))
      .sort()
      .map((key) => ({ key, v1: a.get(key) ?? 0, v2: b.get(key) ?? 0 }));
  for (const difference of differing(month, v2Month))
    note("money.month", difference, difference.key);
  const stored = new Map(v1.ownerDailySpending.map((row) => [row.date, row.spentMinor]));
  for (const difference of differing(stored, v2Day))
    note("money.daily", difference, difference.key.slice(0, 7));
}

function transactionRows(v1: V1Owner, v2: V2, shown: Shown, note: Note) {
  const actual = new Map(v2.transactions.map((row) => [row.id, row]));
  const payees = new Map(v2.payees.map((row) => [row.key, row.categoryId]));
  const drafts = openDrafts(v1);
  const notes = new Map(v1.ingestionSources.map((row) => [row.id, row.extraction.notes]));
  const expected = new Set([...v1.transactions.map((row) => row._id), ...drafts.map((d) => d.id)]);

  const compare = (id: string, fields: Record<string, [expected: unknown, actual: unknown]>) => {
    for (const [field, [want, got]] of Object.entries(fields))
      if (!Equal.equals(want, got))
        note(`transaction.${field}`, { id, v1: want, v2: got });
  };
  const categoryOf = (row: Transaction) =>
    row.categoryOverrideId ?? payees.get(row.payeeKey) ?? null;

  for (const row of v1.transactions) {
    const got = actual.get(row._id);
    if (!got) {
      note("transaction.missing", { id: row._id });
      continue;
    }
    const group = shown.effective.get(payeeKey(row.counterparty)) ?? null;
    const foreign = row.currency !== "IDR";
    compare(row._id, {
      amount: [{ amountMinor: row.amountMinor, currency: row.currency }, v1Money(got)],
      direction: [row.direction === "debit" ? "out" : "in", got.direction],
      date: [row.occurredAt, got.occurredAt],
      deletion: [row.deletedAt, got.deletedAt],
      category: [row.incoming === 1 && group !== "own" ? "income" : group, categoryOf(got)],
      status: [
        [foreign ? "pending" : "posted", foreign ? "fx" : null, null, null, []],
        [got.status, got.pendingReason, got.idr, got.accountId, got.alsoSourceIds],
      ],
      text: [
        [
          row.counterparty,
          row.payeeKey,
          row.reference,
          row.bankTransfer === 1,
          [tripLabel(row, v1.grabReceipts), row.sourceId && notes.get(row.sourceId)]
            .filter(Boolean)
            .join(" · ") || null,
        ],
        [got.counterparty, got.payeeKey, got.reference, got.bankTransfer, got.note],
      ],
      source: [row.emailId ?? row.sourceId, got.sourceId],
    });
  }

  for (const source of drafts) {
    const got = actual.get(source.id);
    if (!got) {
      note("transaction.missing", { id: source.id });
      continue;
    }
    const draft = source.extraction;
    compare(source.id, {
      amount: [{ amountMinor: draft.amountMinor, currency: draft.currency }, v1Money(got)],
      direction: [draft.direction === "debit" ? "out" : "in", got.direction],
      date: [draft.occurredAt, got.occurredAt],
      deletion: [null, got.deletedAt],
      category: [null, got.categoryOverrideId],
      status: [
        ["pending", "draft", []],
        [got.status, got.pendingReason, got.alsoSourceIds],
      ],
      text: [
        [draft.counterparty, payeeKey(draft.counterparty), draft.reference, draft.notes, false],
        [got.counterparty, got.payeeKey, got.reference, got.note, got.bankTransfer],
      ],
      source: [source.id, got.sourceId],
    });
  }

  for (const id of actual.keys()) if (!expected.has(id)) note("transaction.extra", { id });
}

/** Reads "IDR 1.234,56" back into V1's hundredths. */
function textMoney(text: string) {
  const [currency, figure = ""] = text.split(" ");
  const [whole = "", fraction = ""] = figure.split(",");
  return {
    amountMinor: Number(whole.replaceAll(".", "")) * 100 + Number(fraction.padEnd(2, "0")),
    currency,
  };
}

function sourceRows(v1: V1Owner, v2: V2, note: Note) {
  const expect = (
    id: string,
    source: SourceRecord["source"],
    createdAt: number,
    amounts: ReadonlyArray<{ amountMinor: number; currency: string }> | null,
  ) => {
    const got = v2.sources.get(id);
    if (!got) return note("source.missing", { id });
    if (!Equal.equals(got.source, source) || got.createdAt !== createdAt)
      note("source.row", { id, v1: source, v2: got.source });
    const found = got.extraction && got.extraction.items.map(({ amountText }) => textMoney(amountText));
    if (!Equal.equals(found, amounts))
      note("source.extraction", { id, v1: amounts, v2: found });
  };
  const money = ({ amountMinor, currency }: { amountMinor: number; currency: string }) => ({
    amountMinor,
    currency,
  });

  const ordered = [...v1.transactions].sort(
    (a, b) => a._creationTime - b._creationTime || (a._id < b._id ? -1 : 1),
  );
  const emailAmounts = (email: Row<"inboundEmails">) => {
    const { parse } = email;
    if (parse.status === "failed") return null;
    if (parse.status === "unrecognized") return [];
    if (parse.status === "grabReceipt")
      return v1.grabReceipts.filter((row) => row._id === parse.grabReceiptId).map(money);
    const own = ordered.filter((row) => row.emailId === email._id);
    const made = own.length ? own : ordered.filter((row) => row._id === parse.transactionId);
    return made.map(money);
  };

  for (const email of v1.inboundEmails)
    expect(
      email._id,
      {
        kind: "gmail",
        mailbox: email.mailbox,
        messageId: email.gmailMessageId,
        from: email.from,
        subject: email.subject,
        receivedAt: email.receivedAt,
      },
      Math.floor(email._creationTime),
      emailAmounts(email),
    );

  for (const row of v1.ingestionSources) {
    const { kind, consentId } = row;
    const source: SourceRecord["source"] =
      kind === "manual"
        ? {
            kind: "manual",
            actor: consentId ? { kind: "agent", consentId } : { kind: "owner" },
          }
        : kind === "import"
          ? { kind: "csv", consentId: consentId! }
          : { kind: "upload", media: kind === "voice" ? "audio" : "image", consentId: consentId! };
    expect(row.id, source, row.createdAt, [money(row.extraction)]);
  }

  const expected = new Set<unknown>([
    ...v1.inboundEmails.map((row) => row._id),
    ...v1.ingestionSources.map((row) => row.id),
  ]);
  for (const id of v2.sources.keys()) if (!expected.has(id)) note("source.extra", { id });
}

function settledRows(v1: V1Owner, v2: V2, shown: Shown, note: Note) {
  const wanted = [
    ...groups.map(({ id, repeats }) => ({
      id: id as string,
      label: groupLabels[id],
      kind: id === "own" ? "internal" : "spending",
      taxKind: null,
      inRepeatingPayments: repeats,
      archivedAt: null,
    })),
    {
      id: "income",
      label: "Pemasukan",
      kind: "income",
      taxKind: null,
      inRepeatingPayments: true,
      archivedAt: null,
    },
  ];
  const actual = new Map(v2.categories.map((row) => [row.id, row]));
  for (const category of wanted)
    if (!Equal.equals(category, actual.get(category.id))) note("category.row", { v1: category });
  if (v2.categories.length !== wanted.length) note("category.row", { count: v2.categories.length });

  const payees = new Map(v2.payees.map((row) => [row.key, row]));
  for (const key of shown.names) {
    const categoryId = shown.effective.get(key) ?? null;
    const want: Payee = {
      key,
      categoryId,
      suggestedCategoryId: categoryId === null ? (shown.suggestions.get(key) ?? null) : null,
    };
    const got = payees.get(key) ?? { key, categoryId: null, suggestedCategoryId: null };
    if (!Equal.equals(want, got)) note("payee.category", { v1: want, v2: got });
  }
  for (const key of payees.keys()) if (!shown.names.has(key)) note("payee.extra", { key });

  const connection = v1.gmailConnections[0];
  const allowed: ReadonlyArray<Sender> = connection
    ? (JSON.parse(connection.sources) as string[]).flatMap((id): Sender[] => {
        // V1's own list. `receipts` is not on it: V2 has no match for it.
        const source = emailSources.find((entry) => entry.id === id);
        if (!source) return [];
        return source.sender === null
          ? source.subjects.map((subject) => ({ kind: "forwarded", subject }))
          : [{ kind: "domain", domain: source.sender.split("@")[1]! }];
      })
    : defaultSettings.senders;
  const inOrder = (senders: ReadonlyArray<Sender>) =>
    senders.map((sender) => JSON.stringify(sender)).sort();
  if (!Equal.equals(inOrder(allowed), inOrder(v2.settings.senders)))
    note("settings.senders", { v1: allowed, v2: v2.settings.senders });
  if (v2.settings.ownerNames.length) note("settings", { v2: v2.settings.ownerNames });

  const latest = [...v1.ownerSpendingRules].sort((a, b) => b.revision - a.revision)[0];
  const alert = (latest?.rules.alertIdr ?? defaultPolicy.alertIdr) * 100;
  if (v2.settings.transferCheckMinIdr !== alert || v2.settings.zone !== "WIB")
    note("settings", { v1: alert, v2: v2.settings });

  const ends = v1.repeatingPaymentEnds.map(({ name, currency, lastPaidAt }) =>
    JSON.stringify([name, currency, "out", lastPaidAt]),
  );
  const dismissed = v2.dismissals.map(({ payeeKey: name, currency, direction, endedAt }) =>
    JSON.stringify([name, currency, direction, endedAt]),
  );
  if (!Equal.equals(ends.sort(), dismissed.sort())) note("dismissal", { v1: ends, v2: dismissed });
  for (const { payeeKey: name, currency, amount } of v2.dismissals) {
    const paid = v1.transactions
      .filter((row) => payeeKey(row.counterparty) === name && row.currency === currency)
      .map((row) => row.amountMinor / v1Scale(currency));
    if (amount < Math.min(...paid) || amount > Math.max(...paid))
      note("dismissal", { name, amount });
  }

  // V2 keeps some of V1's columns and renames userId to ownerId, so V2's rows name the columns.
  const same = (
    rule: string,
    want: ReadonlyArray<Record<string, unknown>>,
    got: ReadonlyArray<Record<string, unknown>>,
  ) => {
    const columns = Object.keys(got[0] ?? {}).filter((column) => column !== "ownerId");
    const picked = (rows: typeof want) =>
      rows.map((row) => JSON.stringify(columns.map((column) => row[column] ?? null))).sort();
    if (!Equal.equals(picked(want), picked(got)))
      note(rule, { v1: want.length, v2: got.length });
  };
  same("grant", v1.mcpGrants, v2.grants);
  same("analytics", v1.ownerAnalytics, v2.analytics);
  if (!v1.hasTokens) return;
  // V1's run is dropped, and the columns V1 never had start empty.
  const carried = v1.gmailConnections.map((row) => ({
    ...row,
    runId: null,
    runFrom: null,
    runThrough: null,
    pageToken: null,
    leaseToken: null,
    leaseUntil: 0,
    pass: 0,
    found: 0,
    tries: 0,
    retryAt: 0,
    lookedBackAt: v1.asOf,
    lastError: row.lastError === null || row.lastError === "reconnect" ? row.lastError : "temporary",
    migrated: 1,
  }));
  const read = v2.gmail.map((row) => JSON.parse(row["readSenders"] as string) as Sender[]);
  for (const senders of read)
    if (!Equal.equals(inOrder(allowed), inOrder(senders)))
      note("gmail.readSenders", { v1: allowed, v2: senders });
  same(
    "gmail.connection",
    carried,
    v2.gmail.map(({ readSenders: _, ...row }) => row),
  );
  // And V2's own reader takes it.
  const [expected] = carried;
  if (
    !!expected !== !!v2.mailbox ||
    (expected?.lastError ?? null) !== (v2.mailbox?.lastError ?? null)
  )
    note("gmail.unreadable", { v1: expected?.lastError, v2: v2.mailbox });
}

function history(v1: V1Owner, v2: V2, note: Note) {
  const changes: ReadonlyArray<Change> = v2.changes;
  changes.forEach((change, index) => {
    if (change.id !== index + 1) note("history.number", { id: change.id });
  });

  const entries = changes.flatMap((change) => change.entries.map((entry) => ({ change, entry })));
  const last = new Map<string, ChangeEntry>();
  for (const { entry } of entries)
    last.set(rowId(entry.entity, keyOf(entry.entity, entry.after)), entry);
  const stored = new Map<string, unknown>([
    ...v2.transactions.map((row) => [rowId("transaction", [row.id]), row] as const),
    ...v2.payees.map((row) => [rowId("payee", [row.key]), row] as const),
    [rowId("settings", []), v2.settings],
  ]);
  for (const [id, { entity, after }] of last) {
    const row =
      stored.get(id) ??
      (entity === "payee"
        ? { ...after, categoryId: null, suggestedCategoryId: null }
        : undefined);
    if (!Equal.equals(after, row)) note("history.end", { row: id });
  }

  for (const row of v1.transactions) {
    if (row.deletedAt === null) continue;
    const actor =
      row.deletedBy === "mcp"
        ? { kind: "agent", consentId: row.deletedConsentId }
        : { kind: "owner" };
    const logged = entries.some(
      ({ change, entry }) =>
        entry.entity === "transaction" &&
        entry.after.id === row._id &&
        entry.before?.deletedAt === null &&
        entry.after.deletedAt === row.deletedAt &&
        change.at >= row.deletedAt! &&
        Equal.equals(change.actor, actor),
    );
    if (!logged) note("history.deletion", { id: row._id });
  }

  for (const batch of v1.groupChangeBatches) {
    if (batch.status !== "applied") continue;
    for (const { payeeKey: key, from, to } of batch.changes) {
      // A change from or to no Group can leave what V1 showed, and then nothing is logged.
      if (from === null || to === null || from === to) continue;
      const logged = entries.some(
        ({ entry }) =>
          entry.entity === "payee" &&
          entry.after.key === key &&
          entry.before?.categoryId === from &&
          entry.after.categoryId === to,
      );
      if (!logged) note("history.batch", { id: batch.id, key });
    }
  }

  let alert = defaultPolicy.alertIdr;
  let moves = 0;
  for (const { rules } of [...v1.ownerSpendingRules].sort((a, b) => a.revision - b.revision)) {
    if (rules.alertIdr !== alert) moves++;
    alert = rules.alertIdr;
  }
  const logged = entries.filter(
    ({ change, entry }) => entry.entity === "settings" && change.actor.kind !== "system",
  ).length;
  if (logged !== moves) note("history.rules", { v1: moves, v2: logged });
}

export async function checkMigration(dump: V1Dump, db: D1Database): Promise<Difference[]> {
  const found = new Map<string, Difference>();
  const noteFor =
    (owner: number): Note =>
    (rule, detail, month) => {
      const id = JSON.stringify([rule, owner, month]);
      const known = found.get(id);
      if (known) {
        known.count++;
        known.detail.push(detail);
      } else
        found.set(id, { rule, owner, ...(month ? { month } : {}), count: 1, detail: [detail] });
    };

  const owners = ownerIds(dump);
  for (const [index, ownerId] of owners.entries()) {
    const note = noteFor(index + 1);
    const v1 = ownerRows(dump, ownerId);
    let v2: V2;
    try {
      v2 = await ownerReads(db, ownerId);
    } catch (error) {
      const { operation, detail } = error as Partial<StoreError>;
      note("v2.read", { ownerId, operation, error: detail ?? String(error) });
      continue;
    }
    const shown = v1Shown(v1);
    monthly(v1, v2, shown, note);
    transactionRows(v1, v2, shown, note);
    sourceRows(v1, v2, note);
    settledRows(v1, v2, shown, note);
    history(v1, v2, note);
  }

  const { results } = await db
    .prepare(
      `SELECT ownerId FROM transactions UNION SELECT ownerId FROM sources
       UNION SELECT ownerId FROM categories UNION SELECT ownerId FROM changes`,
    )
    .all<{ ownerId: string }>();
  for (const { ownerId } of results)
    if (!owners.includes(ownerId)) noteFor(0)("owner.extra", { ownerId });

  return [...found.values()];
}
