// One Owner's V1 rows become that Owner's V2 rows and changes. Every mapping rule is here.
// Pure: no I/O, no clock, no random ids.
import { Equal, Schema } from "effect";
import { appleSubjects } from "../../domain/apple";
import { groups, type GroupId } from "../../domain/groups";
import { resolveCategories } from "../../domain/groupSuggestion";
import { payeeKey } from "../../domain/payee";
import { groupLabels } from "../../domain/reportText";
import { defaultPolicy } from "../../domain/spendingPolicy";
import { categoryBook } from "../../worker/category-book";
import { defaultSettings, keyOf, rowId } from "../core/commit.ts";
import {
  ChangeId,
  Minor,
  type Actor,
  type Category,
  type Change,
  type ChangeEntry,
  type Dismissal,
  type ExtractedItem,
  type Extraction,
  type Payee,
  type Sender,
  type Settings,
  type Source,
  type SourceRecord,
  type Transaction,
} from "../core/model.ts";
import { repeatingSeries } from "../core/repeating.ts";
import { MigrationError } from "./errors.ts";
import { amountText, fromV1 } from "./money.ts";
import { categoryRows, tableNames, tripLabel, type Row, type Rows, type V1Dump } from "./v1.ts";

export type V1Owner = Rows & {
  readonly ownerId: string;
  readonly asOf: number;
  readonly hasTokens: boolean;
};

export type OwnerPlan = {
  readonly ownerId: string;
  readonly categories: ReadonlyArray<Category>;
  readonly sources: ReadonlyArray<SourceRecord>;
  readonly transactions: ReadonlyArray<Transaction>;
  readonly payees: ReadonlyArray<Payee>;
  readonly dismissals: ReadonlyArray<Dismissal>;
  /** Null when V1 holds no spending rules and no Gmail connection, so V2's default applies. */
  readonly settings: Settings | null;
  readonly changes: ReadonlyArray<Change>;
  /** Null when the dump holds no tokens, so the writer leaves V2's connections alone. */
  readonly gmailConnections: ReadonlyArray<CarriedConnection> | null;
  readonly mcpGrants: Rows["mcpGrants"];
  readonly ownerAnalytics: Rows["ownerAnalytics"];
};

export const INCOME = "income";

export const categories: ReadonlyArray<Category> = [
  ...groups.map(({ id, repeats }) => ({
    id,
    label: groupLabels[id],
    kind: id === "own" ? ("internal" as const) : ("spending" as const),
    taxKind: null,
    inRepeatingPayments: repeats,
    archivedAt: null,
  })),
  {
    id: INCOME,
    label: "Pemasukan",
    kind: "income",
    taxKind: null,
    inRepeatingPayments: true,
    archivedAt: null,
  },
];

const groupIds = new Set<string>(groups.map(({ id }) => id));
const migrationActor: Actor = { kind: "system", job: "migration" };

const fail = (rule: string, row: string, detail?: string): never => {
  throw new MigrationError(rule, row, detail);
};
const found = <A>(value: A | undefined, rule: string, row: string): A =>
  value ?? fail(rule, row);
const byId = <A>(rows: ReadonlyArray<A>, id: (row: A) => string) =>
  new Map(rows.map((row) => [id(row), row]));
const compare = (a: number | string, b: number | string) => (a < b ? -1 : a > b ? 1 : 0);

export const ownerIds = (dump: V1Dump): string[] =>
  [
    ...new Set(tableNames.flatMap((name) => dump.tables[name].map(({ userId }) => userId))),
  ].sort();

export function ownerRows(dump: V1Dump, ownerId: string): V1Owner {
  const tables = Object.fromEntries(
    tableNames.map((name) => [name, dump.tables[name].filter((row) => row.userId === ownerId)]),
  ) as unknown as Rows;
  return { ...tables, ownerId, asOf: dump.asOf, hasTokens: dump.hasTokens };
}

export const planDump = (dump: V1Dump): OwnerPlan[] =>
  ownerIds(dump).map((ownerId) => planOwner(ownerRows(dump, ownerId)));

function knownGroup(group: string | null, row: string): GroupId | null {
  if (group !== null && !groupIds.has(group)) fail("group.unknown", row, group);
  return group as GroupId | null;
}

/** What V1 shows each Payee name as, the way V1 computes it. */
function v1View(rows: Pick<V1Owner, "payees" | "payeeAiGroups">, names: Iterable<string>) {
  const { payees, hints } = categoryBook(categoryRows(rows.payees, rows.payeeAiGroups));
  const { effective, suggestions } = resolveCategories(
    Array.from(names, (counterparty) => ({ counterparty })),
    payees,
    hints,
  );
  return (name: string): Payee => {
    const categoryId = effective.get(name) ?? null;
    return {
      key: name,
      categoryId,
      suggestedCategoryId: categoryId === null ? (suggestions.get(name) ?? null) : null,
    };
  };
}

const isBlank = ({ categoryId, suggestedCategoryId }: Payee) =>
  categoryId === null && suggestedCategoryId === null;

function moneyOf(amountMinor: number, currency: string, row: string): Transaction["money"] {
  if (!/^[A-Z]{3}$/.test(currency)) fail("money.currency", row, currency);
  if (amountMinor < 0) fail("money.negative", row);
  const amount = fromV1(amountMinor, currency);
  // Zero-decimal currencies have no hundredths, so a remainder would be lost money.
  if (!Number.isInteger(amount)) fail("money.fraction", row, `${currency} ${amountMinor}`);
  return { amount: Minor.make(amount), currency };
}

type Facts = {
  readonly money: Transaction["money"];
  readonly direction: Transaction["direction"];
  readonly parties: ExtractedItem["parties"];
} & Partial<ExtractedItem>;

const itemOf = ({ money, ...facts }: Facts): ExtractedItem => ({
  amountText: amountText(money.amount, money.currency),
  feeText: null,
  totalText: null,
  statedIdrText: null,
  dateText: null,
  timeText: null,
  accountText: null,
  referenceText: null,
  bankTransfer: false,
  suggestedCategoryId: null,
  categorySure: false,
  itemText: null,
  note: null,
  ...facts,
});

const directionOf = (direction: "debit" | "credit") => (direction === "debit" ? "out" : "in");
const partyOf = (counterparty: string, direction: "debit" | "credit") => [
  { text: counterparty, role: direction === "debit" ? ("payee" as const) : ("payer" as const) },
];

const extraction = (
  parser: string,
  extractedAt: number,
  items: ReadonlyArray<ExtractedItem>,
): Extraction => ({ model: `parser:${parser}`, promptVersion: "v1", extractedAt, items });

/** The order that numbers a source's transactions, and their items. */
const inSourceOrder = (rows: Rows["transactions"]) =>
  [...rows].sort((a, b) => compare(a._creationTime, b._creationTime) || compare(a._id, b._id));

/** Convex stamped rows with a fraction of a millisecond. V2 keeps the whole one. */
const createdAtOf = (row: { readonly _creationTime: number }) => Math.floor(row._creationTime);

function emailSources(owner: V1Owner): SourceRecord[] {
  const transactions = byId(owner.transactions, (row) => row._id);
  const made = new Map<string, Row<"transactions">[]>();
  for (const row of inSourceOrder(owner.transactions))
    if (row.emailId !== null) made.set(row.emailId, [...(made.get(row.emailId) ?? []), row]);
  const receipts = byId(owner.grabReceipts, (row) => row._id);
  const read = new Set<string>();

  const readEmail = (email: Row<"inboundEmails">): Extraction | null => {
    const { parse, _id } = email;
    const createdAt = createdAtOf(email);
    switch (parse.status) {
      case "failed":
        return null;
      case "unrecognized":
        return extraction("v1", createdAt, []);
      case "parsed": {
        const named = found(
          transactions.get(parse.transactionId),
          "email.transaction.missing",
          _id,
        );
        const own = made.get(_id) ?? [];
        // An email that shares a reference names another email's transaction and makes none.
        if (own.length && !own.includes(named)) fail("transaction.source.status", _id);
        return extraction(
          named.parserId,
          createdAt,
          (own.length ? own : [named]).map((row) =>
            itemOf({
              money: moneyOf(row.amountMinor, row.currency, row._id),
              direction: directionOf(row.direction),
              parties: partyOf(row.counterparty, row.direction),
              referenceText: row.reference,
              bankTransfer: row.bankTransfer === 1,
            }),
          ),
        );
      }
      case "grabReceipt": {
        const receipt = receipts.get(parse.grabReceiptId);
        if (receipt?.emailId !== _id) return fail("email.grabReceipt.missing", _id);
        read.add(receipt._id);
        return extraction("grab-receipt", createdAt, [
          itemOf({
            money: moneyOf(receipt.amountMinor, receipt.currency, receipt._id),
            direction: "out",
            parties: [receipt.from, receipt.to].map((text) => ({ text, role: "other" as const })),
            referenceText: receipt.bookingCode,
          }),
        ]);
      }
    }
  };

  const sources = owner.inboundEmails.map((email) => ({
    id: email._id,
    source: {
      kind: "gmail" as const,
      mailbox: email.mailbox,
      messageId: email.gmailMessageId,
      from: email.from,
      subject: email.subject,
      receivedAt: email.receivedAt,
    },
    extraction: readEmail(email),
    createdAt: createdAtOf(email),
  }));
  const orphan = owner.grabReceipts.find((receipt) => !read.has(receipt._id));
  if (orphan) fail("grabReceipt.orphan", orphan._id);
  return sources;
}

function sourceKind(row: Row<"ingestionSources">): Source {
  const { id, kind, consentId } = row;
  if (kind === "manual")
    return {
      kind: "manual",
      actor: consentId === null ? { kind: "owner" } : { kind: "agent", consentId },
    };
  if (consentId === null) return fail("ingestion.consent.missing", id);
  if (kind === "import") return { kind: "csv", consentId };
  return { kind: "upload", media: kind === "voice" ? "audio" : "image", consentId };
}

function ingestionRecords(owner: V1Owner): SourceRecord[] {
  return owner.ingestionSources.map((row) => {
    // V1 never stored a media key. One appearing means V1 changed and V2 has no place for it.
    if (row.r2Key !== null) fail("ingestion.media", row.id);
    const draft = row.extraction;
    knownGroup(draft.suggestedGroupId, row.id);
    return {
      id: row.id,
      source: sourceKind(row),
      extraction: extraction(`ingest:${row.kind}`, row.createdAt, [
        itemOf({
          money: moneyOf(draft.amountMinor, draft.currency, row.id),
          direction: directionOf(draft.direction),
          parties: partyOf(draft.counterparty, draft.direction),
          dateText: draft.occurredDate,
          timeText: draft.occurredTime ?? null,
          accountText: draft.paymentMethod,
          referenceText: draft.reference,
          suggestedCategoryId: draft.suggestedGroupId,
          note: draft.notes,
        }),
      ]),
      createdAt: row.createdAt,
    };
  });
}

/** The source a V1 Transaction came from, checked from both ends of the link. */
function sourceIdOf(
  row: Row<"transactions">,
  emails: ReadonlyMap<string, Row<"inboundEmails">>,
  ingested: ReadonlyMap<string, Row<"ingestionSources">>,
): string {
  const { _id, emailId, sourceId } = row;
  if ((emailId === null) === (sourceId === null)) fail("transaction.source.ambiguous", _id);
  if (emailId !== null) {
    const { parse } = found(emails.get(emailId), "transaction.source.missing", _id);
    if (parse.status !== "parsed") fail("transaction.source.status", _id);
    return emailId;
  }
  const source = found(ingested.get(sourceId!), "transaction.source.missing", _id);
  if (source.status !== "committed" || source.transactionId !== _id)
    fail("transaction.source.status", _id);
  return source.id;
}

/** Each committed transaction, numbered within its source in the order V1 made them. */
function committed(owner: V1Owner, payeeOf: (name: string) => Payee): Transaction[] {
  const emails = byId(owner.inboundEmails, (row) => row._id);
  const ingested = byId(owner.ingestionSources, (row) => row.id);
  const numbered = new Map<string, number>();
  return inSourceOrder(owner.transactions).map((row) => {
    const sourceId = sourceIdOf(row, emails, ingested);
    if (row.payeeKey !== payeeKey(row.counterparty))
      fail("transaction.payeeKey.mismatch", row._id);
    if (row.incoming === 1 && row.direction !== "credit")
      fail("transaction.incoming.debit", row._id);
    if ((row.deletedAt === null) !== (row.deletedBy === null))
      fail("transaction.deletedBy.missing", row._id);
    const money = moneyOf(row.amountMinor, row.currency, row._id);
    const itemIndex = numbered.get(sourceId) ?? 0;
    numbered.set(sourceId, itemIndex + 1);
    const foreign = money.currency !== "IDR";
    const notes = [tripLabel(row, owner.grabReceipts), ingested.get(sourceId)?.extraction.notes];
    return {
      id: row._id,
      sourceId,
      itemIndex,
      alsoSourceIds: [],
      status: foreign ? "pending" : "posted",
      pendingReason: foreign ? "fx" : null,
      occurredAt: row.occurredAt,
      money,
      idr: null,
      direction: directionOf(row.direction),
      payeeKey: row.payeeKey,
      counterparty: row.counterparty,
      accountId: null,
      categoryOverrideId:
        row.incoming === 1 && payeeOf(row.payeeKey).categoryId !== "own" ? INCOME : null,
      reference: row.reference,
      bankTransfer: row.bankTransfer === 1,
      note: notes.filter(Boolean).join(" · ") || null,
      deletedAt: row.deletedAt,
    };
  });
}

/** Open drafts wait as pending rows. */
function drafts(owner: V1Owner, taken: ReadonlyArray<Transaction>): Transaction[] {
  const ids = new Set(taken.map(({ id }) => id));
  return owner.ingestionSources
    .filter((row) => row.status === "draft" && row.expiresAt > owner.asOf)
    .sort((a, b) => compare(a.createdAt, b.createdAt) || compare(a.id, b.id))
    .map((row) => {
      const draft = row.extraction;
      if (ids.has(row.id)) fail("transaction.id.collision", row.id);
      return {
        id: row.id,
        sourceId: row.id,
        itemIndex: 0,
        alsoSourceIds: [],
        status: "pending",
        pendingReason: "draft",
        occurredAt: draft.occurredAt,
        money: moneyOf(draft.amountMinor, draft.currency, row.id),
        idr: null,
        direction: directionOf(draft.direction),
        payeeKey: payeeKey(draft.counterparty),
        counterparty: draft.counterparty,
        accountId: null,
        categoryOverrideId: null,
        reference: draft.reference,
        bankTransfer: false,
        note: draft.notes,
        deletedAt: null,
      };
    });
}

function dismissalsOf(
  owner: V1Owner,
  transactions: ReadonlyArray<Transaction>,
  payees: ReadonlyArray<Payee>,
): Dismissal[] {
  const lookup = {
    categories: new Map(categories.map((entry) => [entry.id, entry])),
    payeeCategories: new Map(payees.map(({ key, categoryId }) => [key, categoryId])),
  };
  return owner.repeatingPaymentEnds.map(({ name, currency, lastPaidAt }) => {
    const paid = transactions.filter(
      (row) => row.payeeKey === name && row.money.currency === currency && row.direction === "out",
    );
    const latest = paid
      .filter((row) => row.occurredAt <= lastPaidAt)
      .sort(
        (a, b) =>
          // A live payment first: the Owner may have deleted the one they ended on.
          Number(a.deletedAt !== null) - Number(b.deletedAt !== null) ||
          compare(b.occurredAt, a.occurredAt) ||
          compare(b.id, a.id),
      )[0];
    const anchor = found(latest, "repeatingEnd.payment.missing", `${name}/${currency}`);
    const series = repeatingSeries(paid, lookup, {
      asOf: lastPaidAt + 1,
      zone: defaultSettings.zone,
      dismissed: [],
    }).find(({ rowIds }) => rowIds.includes(anchor.id));
    return {
      payeeKey: name,
      currency,
      direction: "out",
      amount: series?.amount ?? anchor.money.amount,
      endedAt: lastPaidAt,
    };
  });
}

type Event = { readonly at: number; readonly actor: Actor; readonly entries: ChangeEntry[] };

/** V1 applies a stream in one order. A clock that steps back must not reorder it. */
function inOrder(events: ReadonlyArray<Event>): Event[] {
  let latest = 0;
  return events.map((event) => ({ ...event, at: (latest = Math.max(latest, event.at)) }));
}

const actorOf = (consentId: string | null): Actor =>
  consentId === null ? { kind: "owner" } : { kind: "agent", consentId };

function batchEvents(owner: V1Owner, unassigned: (name: string) => Payee): Event[] {
  const applied = owner.groupChangeBatches.flatMap((batch) => {
    if (batch.status === "pending") return [];
    if (batch.status !== "applied" || batch.appliedVersion === null)
      return fail("batch.status", batch.id, batch.status);
    return [{ ...batch, appliedVersion: batch.appliedVersion }];
  });
  applied.sort((a, b) => a.appliedVersion - b.appliedVersion);
  return inOrder(
    applied.map((batch) => ({
      at: batch.createdAt,
      actor: actorOf(batch.consentId),
      entries: batch.changes.flatMap(({ payeeKey: key, from, to }): ChangeEntry[] => {
        const valueOf = (group: string | null): Payee =>
          knownGroup(group, batch.id) === null
            ? unassigned(key)
            : { key, categoryId: group, suggestedCategoryId: null };
        const [before, after] = [valueOf(from), valueOf(to)];
        return Equal.equals(before, after) ? [] : [{ entity: "payee", before, after }];
      }),
    })),
  );
}

function deletionEvents(owner: V1Owner, transactions: ReadonlyArray<Transaction>): Event[] {
  const stored = byId(transactions, (row) => row.id);
  return owner.transactions
    .flatMap((row) => {
      if (row.deletedAt === null) return [];
      if (row.deletedBy === "mcp" && row.deletedConsentId === null)
        fail("transaction.deletedBy.consent", row._id);
      const after = stored.get(row._id)!;
      return [
        {
          at: row.deletedAt,
          actor: actorOf(row.deletedBy === "mcp" ? row.deletedConsentId : null),
          entries: [
            { entity: "transaction" as const, before: { ...after, deletedAt: null }, after },
          ],
        },
      ];
    })
    .sort((a, b) => a.at - b.at || compare(a.entries[0]!.after.id, b.entries[0]!.after.id));
}

const domain = (name: string): Sender => ({ kind: "domain", domain: name });

/**
 * What each V1 source lets in, in V2. `receipts`, any sender with a receipt subject, has no
 * match and drops: it never made a transaction in V1's record.
 */
const sendersOf: Readonly<Record<string, ReadonlyArray<Sender>>> = {
  bca: [domain("bca.co.id")],
  klikbca: [domain("klikbca.com")],
  grab: [domain("grab.com")],
  apple: appleSubjects.map((subject) => ({ kind: "forwarded", subject })),
  receipts: [],
};

const decodeSources = Schema.decodeUnknownSync(
  Schema.fromJsonString(Schema.Array(Schema.String)),
);

/** Null when V1 holds no connection to take them from. */
function connectedSenders(owner: V1Owner): ReadonlyArray<Sender> | null {
  const [connection] = owner.gmailConnections;
  if (!connection) return null;
  return decodeSources(connection.sources).flatMap((source) =>
    found(sendersOf[source], "gmail.source.unknown", `${connection.id}/${source}`),
  );
}

export type CarriedConnection = Rows["gmailConnections"][number] & {
  readonly readSenders: string;
  readonly lookedBackAt: number;
  /** Cleared by V2's first job, after which no rerun writes over the Owner. */
  readonly migrated: 1;
};

/**
 * V1's connections as V2 keeps them. A run of V1's holds a page token for V1's search, so it
 * is dropped. Its senders count as read up to `syncedThrough`, and the daily look back
 * starts its day now, so V2's first run starts where V1 stopped.
 */
function carried(owner: V1Owner): ReadonlyArray<CarriedConnection> {
  const readSenders = JSON.stringify(connectedSenders(owner) ?? []);
  return owner.gmailConnections.map((row) => ({
    ...row,
    runId: null,
    runFrom: null,
    runThrough: null,
    pageToken: null,
    leaseToken: null,
    leaseUntil: 0,
    readSenders,
    lookedBackAt: owner.asOf,
    // V2 knows two errors. Any other is one it can try again.
    lastError: row.lastError === null || row.lastError === "reconnect" ? row.lastError : "temporary",
    migrated: 1,
  }));
}

const settingsOf = (alertIdr: number, senders: ReadonlyArray<Sender>): Settings => ({
  ...defaultSettings,
  transferCheckMinIdr: Minor.make(alertIdr * 100),
  senders,
});

function ruleHistory(owner: V1Owner) {
  const connected = connectedSenders(owner);
  const senders = connected ?? defaultSettings.senders;
  const revisions = [...owner.ownerSpendingRules].sort((a, b) => a.revision - b.revision);
  let alertIdr = defaultPolicy.alertIdr;
  const events: Event[] = [];
  for (const revision of revisions) {
    const next = revision.rules.alertIdr;
    if (next === alertIdr) continue;
    events.push({
      at: revision.createdAt,
      actor: actorOf(revision.consentId),
      entries: [
        {
          entity: "settings",
          before: settingsOf(alertIdr, senders),
          after: settingsOf(next, senders),
        },
      ],
    });
    alertIdr = next;
  }
  const saved = revisions.length > 0 || connected !== null;
  return { events: inOrder(events), settings: saved ? settingsOf(alertIdr, senders) : null };
}

/**
 * The migrated log. V1 moved some rows outside its history, so a last change brings every
 * row in the log to what is stored. Undo of an older change then refuses, as it should.
 */
function history(
  events: ReadonlyArray<Event>,
  stored: (entry: ChangeEntry) => ChangeEntry["after"],
  asOf: number,
): Change[] {
  // A stable sort keeps each stream's own order.
  const ordered = events.filter(({ entries }) => entries.length).sort((a, b) => a.at - b.at);
  const last = new Map<string, ChangeEntry>();
  for (const { entries } of ordered)
    for (const entry of entries)
      last.set(rowId(entry.entity, keyOf(entry.entity, entry.after)), entry);
  const closing = [...last.values()].flatMap((entry) => {
    const row = stored(entry);
    return Equal.equals(entry.after, row)
      ? []
      : [{ entity: entry.entity, before: entry.after, after: row } as ChangeEntry];
  });
  const all = closing.length
    ? [
        ...ordered,
        {
          at: Math.max(asOf, ordered.at(-1)!.at),
          actor: migrationActor,
          entries: closing,
        },
      ]
    : ordered;
  return all.map(({ at, actor, entries }, index) => ({
    id: ChangeId.make(index + 1),
    actor,
    at,
    undoes: null,
    entries,
  }));
}

export function planOwner(owner: V1Owner): OwnerPlan {
  for (const { name, group } of owner.payees) knownGroup(group, name);
  for (const { name, group, suggestion } of owner.payeeAiGroups) {
    knownGroup(group, name);
    knownGroup(suggestion, name);
  }

  const emails = emailSources(owner);
  const ingested = ingestionRecords(owner);
  const emailIds = new Set(emails.map(({ id }) => id));
  const collision = ingested.find(({ id }) => emailIds.has(id));
  if (collision) fail("source.id.collision", collision.id);

  const names = new Set<string>([
    ...owner.transactions.map((row) => row.payeeKey),
    ...owner.payees.map((row) => row.name),
    ...owner.payeeAiGroups.map((row) => row.name),
    ...owner.groupChangeBatches.flatMap((batch) => batch.changes.map((change) => change.payeeKey)),
  ]);
  const payeeOf = v1View(owner, names);
  // A batch that unassigns a Payee leaves what V1 shows without its saved Group.
  const unassigned = (name: string) =>
    v1View({ ...owner, payees: owner.payees.filter((row) => row.name !== name) }, [name])(name);

  const payees = [...names]
    .sort()
    .map(payeeOf)
    .filter((row) => !isBlank(row));
  const made = committed(owner, payeeOf);
  for (const source of owner.ingestionSources)
    if (source.status === "committed" && !made.some((row) => row.id === source.transactionId))
      fail("ingestion.committed.transaction", source.id);
  const transactions = [...made, ...drafts(owner, made)];
  const rules = ruleHistory(owner);
  const stored = byId(transactions, (row) => row.id);

  const changes = history(
    [
      ...batchEvents(owner, unassigned),
      ...deletionEvents(owner, transactions),
      ...rules.events,
    ],
    (entry) => {
      if (entry.entity === "transaction") return stored.get(entry.after.id)!;
      if (entry.entity === "payee") return payeeOf(entry.after.key);
      return rules.settings!;
    },
    owner.asOf,
  );

  if (owner.hasTokens) {
    const bare = owner.gmailConnections.find((row) => row.tokens === undefined);
    if (bare) fail("gmail.tokens.missing", bare.id);
  }

  return {
    ownerId: owner.ownerId,
    categories,
    sources: [...emails, ...ingested],
    transactions,
    payees,
    dismissals: dismissalsOf(owner, made, payees),
    settings: rules.settings,
    changes,
    gmailConnections: owner.hasTokens ? carried(owner) : null,
    mcpGrants: owner.mcpGrants,
    ownerAnalytics: owner.ownerAnalytics,
  };
}
