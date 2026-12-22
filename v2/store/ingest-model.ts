// Recording against a true world of payments. Mail arrives in any order, more than once and
// two at a time, between the Owner's edits and answers. The model knows which payment each
// mail is about, and the Owner it plays answers truthfully.
import { assert, expect, g, generated, host, test, type Choice } from "@anomaly/tear/mbt";
import { Effect, Result } from "effect";
import { taxYear } from "../core/calendar.ts";
import { makeStore, type Edit } from "../core/commit.ts";
import { countedAmount } from "../core/flow.ts";
import { answerDuplicate, matchDays } from "../core/match.ts";
import { ChangeId, type Direction, type ExtractedItem, type Transaction } from "../core/model.ts";
import { AiUnreadable, CurrentOwner, Fx, Store, type Adapter, type Rate } from "../core/services.ts";
import { frankfurterFx, type FxFetch } from "../ingest/fx.ts";
import { record } from "../ingest/record.ts";
import { settleFx } from "../ingest/settle.ts";
import { item, mail, reading, wib, written } from "../ingest/testing.ts";
import { addCategory, lock, owner, run, type Harness } from "./testing.ts";

const minute = 60_000;
const day = 86_400_000;
const lockable = 2025;

// The first cluster straddles New Year: a mail at 23:58 and its copy of the payment at 00:01.
const days = {
  newYear: wib("2025-12-31T23:30:00"),
  june: wib("2026-06-10T12:00:00"),
  nextDay: wib("2026-06-11T12:00:00"),
  july: wib("2026-07-10T12:00:00"),
};
// Two payments of a day are under an hour apart or well over, and two mails about one
// payment differ by minutes: the table's hour is never the edge of a case.
const slots = [0, 0, 20, 28, 200];

const senders = {
  bca: "alerts@bca.co.id",
  mandiri: "info@bankmandiri.co.id",
  shop: "receipts@merchant.example.test",
};
type Sender = keyof typeof senders;

/** The market's rupiah for a dollar, and the bank's for ten: the bank's is the smaller. */
const market = 16_000;
const charged = 158_000;
const fee = 2_500;

const rupiah = (amount: number) => `IDR ${amount.toLocaleString("en-US")}.00`;
const sen = (amount: number) => amount * 100;

type MailSpec = {
  readonly id: string;
  readonly sender: Sender;
  readonly item: Partial<ExtractedItem> & { name: string };
  /** The amount is missing from the text, as when the model invents one. */
  readonly garbled: boolean;
  /** Whether it states what the bank took. */
  readonly shows: boolean;
  /** Minutes after the payment that it is read. */
  readonly lag?: number;
};

/** What `pay` draws. */
type Spec = {
  kind: "shop" | "ride" | "tip" | "bill" | "abroad" | "market" | "refund";
  merchant: "Rekaan" | "Khayalan";
  amount: number;
  day: keyof typeof days;
  slot: number;
  alert: "bca" | "mandiri" | null;
  receipt: boolean;
  /** `digits` is a long number that redaction tags and `extract` puts back. */
  reference: "own" | "digits" | "none";
  /** Which mail of a foreign charge states the rupiah, or prints only rupiah. */
  shown: "rupiahAlert" | "alertStates" | "receiptStates" | "noneStates";
  /** The bank adds a fee the shop does not print. */
  fee: boolean;
  /** A mail that writes its time without seconds. */
  coarse: "alert" | "receipt" | null;
  /** The receipt prints a day and no time, and is read this many minutes later. */
  untimed: number | null;
  resend: "alert" | "receipt" | null;
  garble: "alert" | "receipt" | null;
  skew: number;
};

type Payment = {
  readonly id: string;
  readonly kind: Spec["kind"];
  readonly at: number;
  readonly direction: Direction;
  readonly amount: number;
  /** What the bank took, in sen. */
  readonly real: number;
  /** What counts when no mail that was read states the bank's figure. */
  readonly estimate: number;
  /** The references and booking codes its mails print. */
  readonly codes: ReadonlyArray<string>;
  readonly mails: ReadonlyArray<MailSpec>;
};

function paymentOf(n: number, drawn: Spec, earlier: ReadonlyArray<Payment>): Payment {
  // A tip needs a ride, and a refund a sale to repeat.
  const ride = earlier.findLast((each) => each.kind === "ride");
  const sale = earlier.findLast((each) => each.kind === "shop" && each.codes.length > 0);
  const kind =
    drawn.kind === "tip" && !ride ? "ride" : drawn.kind === "refund" && !sale ? "shop" : drawn.kind;
  const spec = { ...drawn, kind };

  let at = days[spec.day] + spec.slot * minute;
  const code = `A-7X00${String(n).padStart(4, "0")}`;
  const own = `INV-${String(n).padStart(6, "0")}`;
  const customer = "530000000001";
  const digits = String(900_000_000_000 + n);

  let amount = spec.amount;
  let real = sen(amount);
  let estimate = real;
  let direction: Direction = "out";
  let codes: string[] = [];
  let alert: MailSpec["item"];
  let receipt: MailSpec["item"];
  let alertShows = true;
  let receiptShows = true;
  /** Minutes the alert writes after the payment. */
  let late = 0;

  const printedAs = (ownCode: string) =>
    spec.reference === "own" ? ownCode : spec.reference === "digits" ? digits : null;

  if (kind === "ride") {
    codes = [code];
    alert = { name: `GOJ* ${code}`, amountText: rupiah(amount) };
    receipt = { name: "Gojek", amountText: rupiah(amount), referenceText: code, itemText: "Ride" };
  } else if (kind === "tip") {
    // The receipt repeats the ride's code and pickup time. The bank charges it later.
    at = ride!.at;
    codes = [...ride!.codes];
    late = 2;
    alert = { name: `GOJ* ${codes[0]}`, amountText: rupiah(amount) };
    receipt = { name: "Gojek", amountText: rupiah(amount), referenceText: codes[0]!, itemText: "Tip" };
  } else if (kind === "refund") {
    amount = sale!.amount;
    real = estimate = sen(amount);
    direction = "in";
    codes = [...sale!.codes];
    alert = { name: "REKAAN JAKARTA", amountText: rupiah(amount), referenceText: codes[0]! };
    receipt = { name: "PT Rekaan", amountText: rupiah(amount), referenceText: codes[0]! };
  } else if (kind === "bill") {
    // A customer number, the same one every month.
    const printed = spec.reference === "none" ? null : customer;
    if (printed) codes = [printed];
    alert = { name: "PLN PRABAYAR", amountText: rupiah(amount), referenceText: printed };
    receipt = { name: "PLN", amountText: rupiah(amount), referenceText: printed };
  } else if (kind === "abroad") {
    const stated = `Rp ${charged.toLocaleString("id-ID")}`;
    const inAlert = spec.reference === "own";
    const name = inAlert ? `AWAN REKAAN ${own}` : "AWAN REKAAN";
    if (inAlert) codes = [own];
    real = sen(charged);
    estimate = sen(10 * market);
    alertShows = spec.shown !== "receiptStates";
    receiptShows = spec.shown === "rupiahAlert" || spec.shown === "receiptStates";
    alert =
      spec.shown === "rupiahAlert" || spec.shown === "noneStates"
        ? { name, amountText: rupiah(charged) }
        : {
            name,
            amountText: "USD 10.00",
            statedIdrText: spec.shown === "alertStates" ? stated : null,
          };
    receipt = {
      name: "Awan Rekaan",
      amountText: "USD 10.00",
      statedIdrText: receiptShows ? stated : null,
      referenceText: inAlert ? own : null,
    };
  } else if (kind === "market") {
    // Nobody states the rupiah, so the market prices it. Its own amount keeps it apart.
    real = estimate = sen(7 * market);
    alert = { name: "AWAN KHAYALAN", amountText: "USD 7.00" };
    receipt = { name: "Awan Khayalan", amountText: "USD 7.00" };
  } else {
    const printed = printedAs(own);
    if (printed) codes = [printed];
    alert = {
      name: `${spec.merchant.toUpperCase()} JAKARTA`,
      amountText: rupiah(amount),
      referenceText: printed,
    };
    receipt = { name: `PT ${spec.merchant}`, amountText: rupiah(amount), referenceText: printed };
    if (spec.fee) {
      real = sen(amount + fee);
      receiptShows = false;
      alert = { ...alert, feeText: rupiah(fee) };
    }
  }

  // A sure pick, so a payee the Owner has categorized is offered another category.
  const sure = { suggestedCategoryId: "c1", categorySure: true };
  const mails: MailSpec[] = [];
  const add = (
    part: "alert" | "receipt",
    sender: Sender,
    fields: MailSpec["item"],
    after: number,
    shows: boolean,
  ) => {
    const time = written(at + after * minute);
    const lag = part === "receipt" ? spec.untimed : null;
    if (direction === "in") fields = { ...fields, direction };
    const made: MailSpec = {
      id: `p${n}-${part}`,
      sender,
      item: {
        ...time,
        ...(spec.coarse === part ? { timeText: time.timeText.slice(0, 5) } : {}),
        ...(lag === null ? {} : { timeText: null }),
        ...fields,
      },
      ...(lag === null ? {} : { lag }),
      garbled: spec.garble === part,
      shows,
    };
    mails.push(made);
    if (spec.resend === part) mails.push({ ...made, id: `${made.id}-again` });
  };
  const paid = spec.alert ?? (spec.receipt ? null : "bca");
  if (paid) add("alert", paid, { ...alert, ...sure }, late, alertShows);
  if (spec.receipt || !paid)
    add("receipt", "shop", receipt, kind === "tip" ? 0 : spec.skew, receiptShows);
  return { id: `p${n}`, kind, at, direction, amount, real, estimate, codes, mails };
}

/** Whether the table takes a later mail for proof against a row that holds `held`. */
function provesAgainst(
  later: MailSpec,
  held: ReadonlyArray<MailSpec>,
  codes: ReadonlyArray<string>,
): boolean {
  if (later.garbled) return false;
  const fields = JSON.stringify(later.item);
  // The same mail again, to the second.
  const again = held.some(
    (each) => each.sender === later.sender && JSON.stringify(each.item) === fields,
  );
  if (again && later.item.timeText?.length === 8) return true;
  // Another sender's mail with the same code and the same figure.
  const prints = (mail: MailSpec, code: string) =>
    mail.item.referenceText === code || mail.item.name.includes(code);
  return (
    held.every((each) => each.sender !== later.sender) &&
    held.some(
      (each) =>
        !later.item.feeText &&
        !each.item.feeText &&
        each.item.amountText === later.item.amountText &&
        codes.some(
          (code) =>
            prints(each, code) &&
            prints(later, code) &&
            (each.item.referenceText === code || later.item.referenceText === code),
        ),
    )
  );
}

const meet = <A>(a: ReadonlyArray<A>, b: ReadonlyArray<A>) => a.some((value) => b.includes(value));

/**
 * Whether the table can take a mail of one payment for proof of the other: a reference that
 * fits, with equal money, within its three days.
 */
const confusable = (a: Payment, b: Payment) =>
  a.direction === b.direction &&
  meet([a.real, a.estimate], [b.real, b.estimate]) &&
  meet(a.codes, b.codes) &&
  Math.abs(a.at - b.at) <= matchDays * day + 60 * minute;

/** The payments a chain of confusable ones reaches from this one, itself included. */
function groupOf(first: Payment, all: ReadonlyArray<Payment>): Payment[] {
  const group = [first];
  for (const member of group)
    for (const other of all)
      if (!group.includes(other) && confusable(member, other)) group.push(other);
  return group;
}

/** Mail that states a time to the second is told apart only by its fields. */
const copies = (payment: Payment) =>
  payment.mails.flatMap(({ sender, item: fields }) =>
    fields.timeText?.length === 8 ? [`${sender} ${JSON.stringify(fields)}`] : [],
  );

/** The corner a new payment would open, by name. */
function corner(payment: Payment, others: ReadonlyArray<Payment>): string | null {
  const group = groupOf(payment, others);
  const writes = (entry: Payment, sender: Sender) =>
    entry.mails.some((each) => each.sender === sender);
  const shared = (Object.keys(senders) as Sender[]).some((sender) =>
    group.every((entry) => writes(entry, sender)),
  );
  if (!shared) return "no sender writes about every payment with this reference and amount";
  if (others.some((other) => meet(copies(other), copies(payment))))
    return "two payments whose mail is a perfect copy";
  const untimed = payment.mails.some((each) => each.item.timeText === null);
  if (untimed && new Set(payment.mails.map((each) => each.item.dateText)).size > 1)
    return "a receipt with no time, and its alert past midnight";
  const foreign = payment.mails.map((each) => each.item.amountText!.startsWith("USD"));
  const stated = payment.mails.some((each) => each.item.statedIdrText);
  if (untimed && !payment.codes.length && new Set(foreign).size > 1 && !stated)
    return "a foreign receipt with no time, and no figure or code its alert prints";
  return null;
}

/** The largest way to give each left its own right. Returns right → left. */
function matching(
  lefts: ReadonlyArray<string>,
  rightsOf: (left: string) => ReadonlyArray<string>,
): Map<string, string> {
  const taken = new Map<string, string>();
  const seat = (left: string, seen: Set<string>): boolean =>
    rightsOf(left).some((right) => {
      if (seen.has(right)) return false;
      seen.add(right);
      const holder = taken.get(right);
      if (holder !== undefined && !seat(holder, seen)) return false;
      taken.set(right, left);
      return true;
    });
  for (const left of lefts) seat(left, new Set());
  return taken;
}

type Row = Transaction & { readonly mails: ReadonlyArray<string> };

type Snapshot = {
  /** Every transaction, deleted ones too, with the mails behind it. */
  readonly rows: ReadonlyArray<Row>;
  readonly payees: ReadonlyArray<{ key: string; categoryId: string | null }>;
  readonly locked: boolean;
};

type Pace = readonly [number, number, number];
type Delivery = { mail: MailSpec; at: number };
type Deletion = { id: string; mails: string[]; payment: string };
/** The true world, as far as the Owner knows it. */
type World = { payments: Payment[] };

type Act =
  | { op: "pay"; spec: Spec }
  | { op: "deliver"; entry: Delivery; pace: Pace }
  | { op: "categorize"; key: string; category: string; pace: Pace }
  | { op: "delete"; row: Deletion }
  | { op: "lock"; locked: boolean }
  | { op: "undo"; change: number }
  | { op: "market"; up: boolean }
  | { op: "settle"; pace: Pace }
  | { op: "answer"; row: string; world: World }
  | { op: "close"; world: World; order: number };

type Reply = {
  readonly outcome: string;
  readonly change?: number;
  /** An answer had to name the row to keep, since the default holds another figure. */
  readonly overrode?: boolean;
  /** An answer said "same payment" about a row the Owner had deleted. */
  readonly struckAgain?: boolean;
};

type App = {
  readonly harness: Harness;
  readonly ownerId: string;
  readonly sources: string[];
  /** The payment the Owner struck with each delete that stands. They know it at once. */
  readonly struck: Map<number, string>;
  readonly rates: Map<string, Rate>;
  up: boolean;
  delivered: number;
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

/** The adapter, with a wait before each read and write, so tear picks how two calls overlap. */
function paced(app: App, [beforeRead, beforeLoad, beforeAppend]: Pace): Adapter {
  const { adapter } = app.harness;
  const queued = <A, E>(hops: number, call: () => Effect.Effect<A, E, CurrentOwner>) =>
    Effect.promise(async () => {
      await pause(hops);
      return inTurn(app, () => run(app.ownerId, Effect.result(call())));
    }).pipe(
      Effect.flatMap((result) =>
        Result.isFailure(result) ? Effect.fail(result.failure) : Effect.succeed(result.success),
      ),
    );
  return {
    ...adapter,
    basis: () => queued(beforeRead, () => adapter.basis()),
    nearby: (query) => queued(0, () => adapter.nearby(query)),
    sourcesById: (ids) => queued(0, () => adapter.sourcesById(ids)),
    transactions: (query) => queued(0, () => adapter.transactions(query)),
    load: (request) => queued(beforeLoad, () => adapter.load(request)),
    append: (write) => queued(beforeAppend, () => adapter.append(write)),
  };
}

const quotes = (app: App): FxFetch => async (url) => {
  const [, date, currency] = /v1\/([\d-]+)\?base=(\w+)/.exec(url)!;
  return app.up
    ? new Response(`{"base":"${currency}","date":"${date}","rates":{"IDR":${market}}}`)
    : new Response("{}", { status: 503 });
};

function provided<A, E>(
  app: App,
  pace: Pace,
  effect: Effect.Effect<A, E, Store | Fx | CurrentOwner>,
) {
  const fx = frankfurterFx({
    fetch: quotes(app),
    // A cache for one trial: the D1 table outlives it and would feed the next.
    cache: {
      get: (currency, date) => Effect.sync(() => app.rates.get(`${currency} ${date}`) ?? null),
      put: (currency, date, rate) =>
        Effect.sync(() => void app.rates.set(`${currency} ${date}`, rate)),
      unservedAt: () => Effect.succeed(null),
      markUnserved: () => Effect.void,
    },
  });
  return run(
    app.ownerId,
    Effect.result(
      effect.pipe(
        Effect.provideService(Store, makeStore(paced(app, pace))),
        Effect.provideService(Fx, fx),
      ),
    ),
    ++app.clock,
  );
}

async function observe(app: App): Promise<Snapshot> {
  const get = <A, E>(effect: Effect.Effect<A, E, CurrentOwner>) => run(app.ownerId, effect);
  const { adapter } = app.harness;
  const rows = (await get(adapter.transactions({ includeDeleted: true, limit: 500 }))).items;
  const sources = new Map(
    (await get(adapter.sourcesById(app.sources))).map(({ id, source }) => [
      id,
      source.kind === "gmail" ? source.messageId : id,
    ]),
  );
  return {
    rows: [...rows]
      .sort((a, b) => a.occurredAt - b.occurredAt || a.id.localeCompare(b.id))
      .map((row) => ({
        ...row,
        mails: [row.sourceId, ...row.alsoSourceIds].map((id) => sources.get(id) ?? id),
      })),
    payees: (await get(adapter.payees({ limit: 500 }))).items,
    locked: (await get(adapter.taxYears())).some((year) => year.lockedAt !== null),
  };
}

/** What the Owner sees, and the head that pins an answer to it. */
async function read(app: App) {
  const { head } = await inTurn(app, () => run(app.ownerId, app.harness.adapter.basis()));
  return { head, ...(await inTurn(app, () => observe(app))) };
}

const commit = async (app: App, edits: ReadonlyArray<Edit>, pace: Pace = [0, 0, 0], head?: number) =>
  run(
    app.ownerId,
    Effect.result(
      makeStore(paced(app, pace)).commit(owner, edits, head === undefined ? {} : { head }),
    ),
    ++app.clock,
  );

const replied = (
  result: Result.Result<ChangeId | null, { readonly _tag: string }>,
): Reply =>
  Result.isFailure(result)
    ? { outcome: result.failure._tag }
    : result.success === null
      ? { outcome: "nothing" }
      : { outcome: "written", change: result.success };

const deliveries = (payments: ReadonlyArray<Payment>): Delivery[] =>
  payments.flatMap((payment) =>
    payment.mails.map((spec) => ({ mail: spec, at: payment.at + (spec.lag ?? 0) * minute })),
  );

const paymentsOf = (payments: ReadonlyArray<Payment>) =>
  new Map(payments.flatMap((payment) => payment.mails.map((each) => [each.id, payment.id])));

const question = (row: Transaction) =>
  row.pendingReason === "duplicate" || row.pendingReason === "grounding";

/** What a payment should count, given which of its mails the record holds. */
const truth = (payment: Payment, held: ReadonlySet<string>) =>
  payment.mails.some((each) => each.shows && held.has(each.id)) ? payment.real : payment.estimate;

const rupiahOf = (row: Transaction) =>
  row.money.currency === "IDR" ? row.money.amount : (row.idr?.amount ?? null);

/**
 * The Owner answers one question and knows the truth. A pending row that stands for a
 * payment no other row counts is another payment. Any other is the same as the row that
 * counts it, and the Owner keeps the one with the true figure.
 */
async function answer(app: App, { payments }: World, id: string | null) {
  const about = paymentsOf(payments);
  const { head, rows, locked } = await read(app);
  const live = rows.filter((row) => row.deletedAt === null);
  const pending = live.find((row) => question(row) && (id === null || row.id === id));
  if (!pending) return null;
  const heldBy = (row: Row) => [...new Set(row.mails.flatMap((each) => about.get(each) ?? []))];
  const struck = new Set(app.struck.values());
  const real = (payment: string) => !struck.has(payment);
  const count = (among: ReadonlyArray<Row>) =>
    matching(
      payments.map((payment) => payment.id).filter(real),
      (payment) => among.filter((row) => heldBy(row).includes(payment)).map((row) => row.id),
    );
  const counted = live.filter((row) => !question(row));
  const before = count(counted);
  const mine = heldBy(pending).filter(real);
  const context = { now: 1, zone: "WIB" as const, lockedYears: locked ? [lockable] : [] };

  let edits: ReadonlyArray<Edit>;
  let overrode = false;
  let struckAgain = false;
  if (!mine.length) {
    // The Owner struck this payment. Its deleted row takes the mail, when one holds it.
    const theirs = rows.find(
      (row) =>
        row.deletedAt !== null &&
        heldBy(row).some((payment) => heldBy(pending).includes(payment)) &&
        !rows.some((other) => other.alsoSourceIds.includes(row.sourceId)),
    );
    struckAgain = theirs !== undefined && pending.pendingReason === "duplicate";
    edits = struckAgain
      ? answerDuplicate(pending, { sameAs: theirs! }, context)
      : [{ op: "set", entity: "transaction", id: pending.id, set: { deletedAt: 1 } }];
  } else if (count([...counted, pending]).size > before.size) {
    edits = answerDuplicate(pending, "another", context);
  } else {
    const [rowId, paymentId] = [...before].find(([, payment]) => mine.includes(payment))!;
    const sameAs = counted.find((row) => row.id === rowId)!;
    const onRows = new Set(rows.flatMap((row) => row.mails));
    const want = truth(payments.find((payment) => payment.id === paymentId)!, onRows);
    const fitting = [pending, sameAs].filter((row) => rupiahOf(row) === want);
    const keep = fitting.length === 1 ? fitting[0] : undefined;
    edits = answerDuplicate(pending, { sameAs, ...(keep ? { keep } : {}) }, context);
    if (keep && !(locked && taxYear(sameAs.occurredAt, "WIB") === lockable)) {
      const [usual] = answerDuplicate(pending, { sameAs }, context);
      overrode = usual?.op === "set" && usual.entity === "transaction" && usual.id === keep.id;
    }
  }
  const result = await commit(app, edits, [0, 0, 0], head);
  return { result, overrode, struckAgain };
}

async function deliver(app: App, { mail: spec, at }: Delivery, pace: Pace): Promise<string> {
  const id = `s${++app.delivered}`;
  app.sources.push(id);
  const fields = junk.includes(spec.id) ? null : item({ ...spec.item });
  const read =
    spec.id === unreadable
      ? new AiUnreadable({ reason: "refused" })
      : reading(fields ? [fields] : [], spec.garbled ? [fields!.amountText] : []);
  const result = await provided(
    app,
    pace,
    record(
      {
        source: mail(spec.id, senders[spec.sender], at),
        reading: read,
        ids: { source: id, transaction: (index) => `${id}-${index}` },
      },
      `${app.ownerId}:g`,
    ),
  );
  return Result.isFailure(result) ? result.failure._tag : result.success;
}

/** The rest of the mail arrives, then the Owner answers every question. */
async function close(app: App, world: World, order: number): Promise<Reply> {
  const settle = async () => {
    for (let round = 0; round < 10; round++) {
      const result = await provided(app, [0, 0, 0], settleFx(100));
      if (Result.isFailure(result)) return result.failure._tag;
      if (result.success.settled === 0) return null;
    }
    return null;
  };
  app.up = true;
  const unlocked = await commit(app, [lock(lockable, null)]);
  if (Result.isFailure(unlocked)) return { outcome: unlocked.failure._tag };
  const all = deliveries(world.payments);
  const shop = (entry: Delivery) => (entry.mail.sender === "shop" ? 1 : 0);
  const ordered = [
    all,
    all.toReversed(),
    all.toSorted((a, b) => shop(a) - shop(b)),
    all.toSorted((a, b) => shop(b) - shop(a)),
  ][order]!;
  for (const entry of ordered) {
    const outcome = await deliver(app, entry, [0, 0, 0]);
    if (outcome !== "recorded" && outcome !== "already") return { outcome };
  }

  let overrode = false;
  for (let asked = 0; asked < 100; asked++) {
    const answered = await answer(app, world, null);
    if (!answered) break;
    const { result } = answered;
    if (Result.isFailure(result) && result.failure._tag !== "Conflict")
      return { outcome: result.failure._tag };
    overrode ||= answered.overrode;
  }
  const failed = await settle();
  return { outcome: failed ?? "closed", overrode };
}

async function act(app: App, action: Act): Promise<Reply> {
  switch (action.op) {
    case "pay":
      return { outcome: "paid" };
    case "deliver":
      return { outcome: await deliver(app, action.entry, action.pace) };
    case "categorize":
      return replied(
        await commit(
          app,
          [{ op: "set", entity: "payee", key: action.key, set: { categoryId: action.category } }],
          action.pace,
        ),
      );
    case "delete": {
      // Pinned, so a mail that joins the row meanwhile stops the delete.
      const { head, rows } = await read(app);
      const { id, mails } = action.row;
      const row = rows.find((each) => each.id === id);
      if (!row || row.deletedAt !== null || !row.mails.every((each) => mails.includes(each)))
        return { outcome: "moved" };
      const deleted = replied(
        await commit(
          app,
          [{ op: "set", entity: "transaction", id, set: { deletedAt: 1 } }],
          [0, 0, 0],
          head,
        ),
      );
      if (deleted.change !== undefined) app.struck.set(deleted.change, action.row.payment);
      return deleted;
    }
    case "lock":
      return replied(await commit(app, [lock(lockable, action.locked ? 1 : null)]));
    case "undo": {
      const result = await run(
        app.ownerId,
        Effect.result(
          makeStore(paced(app, [0, 0, 0])).undo(owner, ChangeId.make(action.change)),
        ),
        ++app.clock,
      );
      if (Result.isSuccess(result)) app.struck.delete(action.change);
      return replied(result);
    }
    case "market":
      app.up = action.up;
      return { outcome: "set" };
    case "settle": {
      const result = await provided(app, action.pace, settleFx());
      return { outcome: Result.isFailure(result) ? result.failure._tag : "settled" };
    }
    case "answer": {
      const answered = await answer(app, action.world, action.row);
      if (!answered) return { outcome: "gone" };
      const { result, overrode, struckAgain } = answered;
      const reply = replied(result);
      return reply.change === undefined ? reply : { ...reply, overrode, struckAgain };
    }
    case "close":
      return close(app, action.world, action.order);
  }
}

type Owned = {
  change: number;
  undo: { key: string; was: string | null } | { payment: string } | null;
};

type State = World & {
  delivered: string[];
  /** Whether the Owner has merged or posted rows by hand. */
  answered: boolean;
  struck: string[];
  /** Payments with mail that reached a locked row, which took no figure from it. */
  frozen: string[];
  /** Each mail on each row after the last step. */
  seen: string[];
  /** Whether the lock changed in the current step. */
  relocked: boolean;
  /** A year that was ever locked may have turned mail away. */
  everLocked: boolean;
  categories: Record<string, string>;
  edits: Owned[];
  closedAt: number;
  /** How many actions ran in the current step. */
  step: number;
  inStep: number;
  /** How many of them were closes. */
  closes: number;
  labels: string[];
};

const pairsOf = (rows: ReadonlyArray<Row>) =>
  rows.flatMap((row) => row.mails.map((id) => ({ row, id, key: `${row.id} ${id}` })));

/** The mail that rows of the locked year took in a step during which it was shut. */
const tookWhileShut = (
  state: { readonly seen: ReadonlyArray<string>; readonly relocked: boolean },
  rows: ReadonlyArray<Row>,
  locked: boolean,
) =>
  locked || state.relocked
    ? pairsOf(rows)
        .filter(
          ({ row, key }) =>
            taxYear(row.occurredAt, "WIB") === lockable && !state.seen.includes(key),
        )
        .map(({ id }) => id)
    : [];

const unreadable = "junk-unreadable";
const junk = ["junk-newsletter", unreadable];
const maxSteps = 22;

let trials = 0;

export function ingestModel(name: string, open: () => Promise<Harness>) {
  const store = host<App, Act, Reply, Snapshot>({
    open: async () => {
      const harness = await open();
      const ownerId = `ingest-${++trials}-${name}`;
      await harness.connectGmail(ownerId, `${ownerId}:g`);
      await run(
        ownerId,
        makeStore(harness.adapter).commit(owner, [addCategory("c1"), addCategory("c2")]),
      );
      return {
        harness,
        ownerId,
        sources: [],
        struck: new Map(),
        rates: new Map(),
        up: true,
        delivered: 0,
        clock: 1_000,
        turn: Promise.resolve(),
      };
    },
    act,
    observe,
  });

  return test<Act, State, { store: typeof store }>({
    id: name,
    maxSteps,
    concurrency: 2,
    hosts: { store },
    state: () => ({
      payments: [],
      delivered: [],
      struck: [],
      frozen: [],
      seen: [],
      relocked: false,
      answered: false,
      everLocked: false,
      categories: {},
      edits: [],
      closedAt: -1,
      step: -1,
      inStep: 0,
      closes: 0,
      labels: [],
    }),
    cover: {
      linked: 20,
      "pending duplicate": 30,
      "pending grounding": 5,
      "pending fx": 2,
      "deliver already": 5,
      "lock written": 3,
      "delete written": 1,
      "undo written": 5,
      "answer written": 5,
      "close closed": 40,
      "a delivery beside another action": 20,
      "paid tip": 3,
      "paid refund": 3,
      "paid abroad": 10,
      "paid untimed": 10,
      "a deleted row asked": 1,
      "totals compared": 40,
    },

    choices(w): Choice<Act>[] {
      const state = w.state;
      const snapshot = w.snapshots.store;
      const world = { payments: state.payments };
      const close = generated<Act>(
        "close",
        g.object({
          op: g.constant("close" as const),
          world: g.constant(world),
          order: g.int(0, 3),
        }),
        1,
      );
      if (w.step >= maxSteps - 1) return [close];

      const pace = g.tuple(g.int(0, 3), g.int(0, 3), g.int(0, 3));
      const pay = generated<Act>(
        "pay",
        g.object({
          op: g.constant("pay" as const),
          spec: g.object({
            kind: g.element<Spec["kind"]>([
              "shop",
              "shop",
              "shop",
              "ride",
              "ride",
              "tip",
              "bill",
              "abroad",
              "abroad",
              "market",
              "refund",
            ]),
            merchant: g.element<Spec["merchant"]>(["Rekaan", "Rekaan", "Khayalan"]),
            amount: g.element([25_000, 25_000, 25_000, 40_000]),
            day: g.element<Spec["day"]>(["june", "june", "june", "nextDay", "july", "newYear"]),
            slot: g.element(slots),
            alert: g.element<Spec["alert"]>(["bca", "bca", "bca", "mandiri", null]),
            receipt: g.element([true, true, false]),
            reference: g.element<Spec["reference"]>(["own", "digits", "none"]),
            shown: g.element<Spec["shown"]>([
              "rupiahAlert",
              "alertStates",
              "receiptStates",
              "noneStates",
            ]),
            fee: g.element([false, false, false, true]),
            coarse: g.element<Spec["coarse"]>([null, null, null, "alert", "receipt"]),
            untimed: g.element([null, null, null, 0, 600]),
            resend: g.element<Spec["resend"]>([null, null, "alert", "receipt"]),
            garble: g.element<Spec["garble"]>([null, null, null, null, null, "alert", "receipt"]),
            skew: g.element([0, 0, 3]),
          }),
        }),
        4,
      );
      const choices: Choice<Act>[] = [pay, close];
      const mails = deliveries(state.payments);
      const trash = junk.map((id) => ({
        mail: { id, sender: "bca" as const, item: { name: id }, garbled: false, shows: false },
        at: days.june,
      }));
      const seen = (entry: { mail: MailSpec }) => state.delivered.includes(entry.mail.id);
      const delivery = (label: string, from: Delivery[], weight: number) =>
        generated<Act>(
          label,
          g.object({ op: g.constant("deliver" as const), entry: g.element(from), pace }),
          weight,
        );
      const waiting = mails.filter((entry) => !seen(entry));
      if (waiting.length) choices.push(delivery("deliver", waiting, 14));
      choices.push(delivery("redeliver", [...trash, ...mails.filter(seen)], 1));

      const questions = snapshot.rows.filter((row) => row.deletedAt === null && question(row));
      if (questions.length)
        choices.push(
          generated<Act>(
            "answer",
            g.object({
              op: g.constant("answer" as const),
              row: g.element(questions.map((row) => row.id)),
              world: g.constant(world),
            }),
            3,
          ),
        );

      const keys = snapshot.payees.map(({ key }) => key);
      if (keys.length)
        choices.push(
          generated<Act>(
            "categorize",
            g.object({
              op: g.constant("categorize" as const),
              key: g.element(keys),
              category: g.element(["c1", "c2"]),
              pace,
            }),
            2,
          ),
        );

      // Excluded by name, "a source without proof after its row was deleted": the Owner
      // deletes a row that is all one payment, and every mail about it that is not on the row
      // proves itself against it.
      const about = paymentsOf(state.payments);
      const deletable = snapshot.rows.flatMap((row) => {
        if (row.deletedAt !== null || row.status !== "posted") return [];
        const payment = state.payments.find((entry) => entry.id === about.get(row.mails[0]!));
        if (!payment) return [];
        const own = payment.mails.map(({ id }) => id);
        if (!row.mails.every((id) => own.includes(id))) return [];
        const held = payment.mails.filter(({ id }) => row.mails.includes(id));
        const alone = groupOf(payment, state.payments).length === 1;
        const missing = payment.mails.filter(({ id }) => !row.mails.includes(id));
        // Once one mail of a sender is in, only a copy to the second proves the next.
        const proves = (later: MailSpec) =>
          (later.item.timeText?.length === 8 ||
            missing.every((other) => other === later || other.sender !== later.sender)) &&
          provesAgainst(later, held, alone ? payment.codes : []);
        return missing.every(proves) ? [{ id: row.id, mails: own, payment: payment.id }] : [];
      });
      if (deletable.length)
        choices.push(
          generated<Act>(
            "delete",
            g.object({ op: g.constant("delete" as const), row: g.element(deletable) }),
            3,
          ),
        );

      choices.push(
        generated<Act>(
          "lock",
          g.object({ op: g.constant("lock" as const), locked: g.constant(!snapshot.locked) }),
          2,
        ),
        generated<Act>(
          "market",
          g.object({ op: g.constant("market" as const), up: g.element([true, false, false]) }),
          1,
        ),
        generated<Act>("settle", g.object({ op: g.constant("settle" as const), pace }), 1),
      );
      const last = state.edits.at(-1);
      if (last)
        choices.push(generated<Act>("undo", g.constant<Act>({ op: "undo", change: last.change }), 2));
      return choices;
    },

    act(w, action) {
      const state = w.state;
      if (state.step !== w.step) {
        const { rows, locked } = w.snapshots.store;
        const about = paymentsOf(state.payments);
        state.frozen.push(
          ...tookWhileShut(state, rows, locked).flatMap((id) => about.get(id) ?? []),
        );
        state.seen = pairsOf(rows).map(({ key }) => key);
        state.step = w.step;
        state.inStep = 0;
        state.closes = 0;
        state.labels = [];
        state.relocked = false;
      }
      if (action.op === "lock") state.relocked = true;
      state.inStep++;
      if (action.op === "close") state.closes++;
      if (action.op === "pay") {
        const payment = paymentOf(state.payments.length + 1, action.spec, state.payments);
        const opened = corner(payment, state.payments);
        if (opened) state.labels.push(`excluded: ${opened}`);
        else {
          state.payments.push(payment);
          state.labels.push(`paid ${payment.kind}`);
          if (payment.mails.some((each) => each.lag !== undefined))
            state.labels.push("paid untimed");
        }
      }
      w.hosts.store.send(action);
    },

    reply(w, sent, reply) {
      const action = sent.action as Act;
      const { outcome, change, overrode, struckAgain } = reply as Reply;
      const state = w.state;
      assert(outcome !== "StoreError", "no-store-error", `${action.op} hit a StoreError`);
      if (overrode) state.labels.push("the default keeps the wrong row");
      if (struckAgain) state.labels.push("a deleted row asked");
      if (action.op === "deliver") {
        const { id } = action.entry.mail;
        assert(
          outcome === "recorded" || outcome === "already",
          "every-mail-is-recorded",
          `${id} ended as ${outcome}`,
        );
        if (!state.delivered.includes(id) && !junk.includes(id)) state.delivered.push(id);
        if (state.inStep > 1) state.labels.push("a delivery beside another action");
        state.labels.push(`deliver ${outcome}`);
        return;
      }
      if (action.op === "close") {
        // A round may lock the year under an answer, or commit past what record can retry.
        if (state.inStep > 1 && (outcome === "YearLocked" || outcome === "Conflict")) return;
        assert(outcome === "closed", "the-owner-can-answer-everything", `close ended as ${outcome}`);
        state.closedAt = w.step;
        state.answered = true;
        for (const { mail: each } of deliveries(action.world.payments))
          if (!state.delivered.includes(each.id)) state.delivered.push(each.id);
        state.labels.push("close closed");
        return;
      }
      if (["lock", "delete", "categorize", "undo", "answer"].includes(action.op))
        state.labels.push(`${action.op} ${outcome}`);
      if (change === undefined) return;
      if (action.op === "lock") {
        if (action.locked) state.everLocked = true;
        state.edits.push({ change, undo: null });
      }
      if (action.op === "answer") {
        state.answered = true;
        state.edits.push({ change, undo: null });
      }
      if (action.op === "delete") {
        const { payment } = action.row;
        state.struck.push(payment);
        state.edits.push({ change, undo: { payment } });
      }
      if (action.op === "categorize") {
        state.edits.push({
          change,
          undo: { key: action.key, was: state.categories[action.key] ?? null },
        });
        state.categories[action.key] = action.category;
      }
      if (action.op === "undo") {
        const at = state.edits.findIndex((entry) => entry.change === action.change);
        const [undone] = at < 0 ? [] : state.edits.splice(at, 1);
        const undo = undone?.undo;
        if (!undo) return;
        if ("payment" in undo) state.struck = state.struck.filter((id) => id !== undo.payment);
        else if (undo.was === null) delete state.categories[undo.key];
        else state.categories[undo.key] = undo.was;
      }
    },

    check(w) {
      const state = w.state;
      const { rows, payees, locked } = w.snapshots.store;
      const about = paymentsOf(state.payments);
      const specOf = new Map(deliveries(state.payments).map((each) => [each.mail.id, each.mail]));
      const onRows = new Set(rows.flatMap((row) => row.mails));
      const live = rows.filter((row) => row.deletedAt === null);
      const byId = new Map(state.payments.map((payment) => [payment.id, payment]));
      const paymentsOn = (mails: ReadonlyArray<string>) => [
        ...new Set(mails.flatMap((id) => about.get(id) ?? [])),
      ];

      // Read, and on no row: only a locked year may do that.
      const turnedAway = state.delivered.filter((id) => !onRows.has(id));
      expect(
        turnedAway.filter(
          (id) =>
            !(state.everLocked && taxYear(byId.get(about.get(id)!)!.at, "WIB") === lockable),
        ),
        "no-mail-vanishes",
      ).toEqual([]);

      // Only mail that could be taken for proof may put two payments on one row.
      expect(
        rows
          .map((row) => paymentsOn(row.mails))
          .filter((ids) => {
            if (ids.length < 2) return false;
            const group = groupOf(byId.get(ids[0]!)!, state.payments).map(({ id }) => id);
            return !ids.every((id) => group.includes(id));
          }),
        "different-payments-are-never-linked-without-the-owner",
      ).toEqual([]);

      // Excluded by name, "a lock turned away the mail that told them apart" and "the Owner
      // put two of one sender's mails on one row".
      const lookAlikes = (ids: ReadonlyArray<string>) =>
        ids.flatMap((id) => {
          const group = groupOf(byId.get(id)!, state.payments);
          return group.length > 1 ? group.map((payment) => payment.id) : [];
        });
      const refused = lookAlikes(paymentsOn(turnedAway));
      const paired = live.flatMap((row) =>
        Object.keys(senders).flatMap((sender) => {
          const theirs = paymentsOn(row.mails.filter((id) => specOf.get(id)?.sender === sender));
          return theirs.length > 1 ? theirs : [];
        }),
      );
      // Until the Owner has merged rows by hand, one sender's mail never pairs two payments.
      if (!state.answered) expect(paired, "one-sender-never-pairs-two-payments").toEqual([]);
      const disturbed = new Set([...refused, ...lookAlikes(paired)]);

      // A row in a locked year takes mail and keeps its figure, so either figure may stand.
      const frozen = new Set([...state.frozen, ...paymentsOn(tookWhileShut(state, rows, locked))]);

      const owed = state.payments.filter(
        (payment) =>
          !state.struck.includes(payment.id) &&
          payment.mails.some(({ id }) => state.delivered.includes(id) && onRows.has(id)),
      );
      const holding = (payment: string, among: ReadonlyArray<Row>) =>
        among.filter((row) => row.mails.some((id) => about.get(id) === payment)).map((r) => r.id);

      // Excluded by name, "mail still to come": a payment may sit on another's row until the
      // sender that writes about all of its look-alikes has been heard about each.
      const heard = (payment: Payment) => {
        const group = groupOf(payment, state.payments);
        return (
          group.length === 1 ||
          Object.keys(senders).some((sender) =>
            group.every((member) => {
              const theirs = member.mails.filter((each) => each.sender === sender);
              return theirs.length > 0 && theirs.every(({ id }) => state.delivered.includes(id));
            }),
          )
        );
      };
      const kept = owed
        .filter((payment) => !disturbed.has(payment.id) && heard(payment))
        .map(({ id }) => id);
      const seated = new Set(matching(kept, (id) => holding(id, live)).values());
      expect(
        kept.filter((id) => !seated.has(id)),
        "every-payment-keeps-a-row-of-its-own",
      ).toEqual([]);

      const posted = live.filter((row) => row.status === "posted");
      const stands = matching(
        state.payments.map(({ id }) => id),
        (id) => holding(id, posted),
      );
      expect(
        posted.filter((row) => !stands.has(row.id)).map((row) => row.mails),
        "no-payment-counts-twice-without-a-question",
      ).toEqual([]);

      expect(
        rows
          .filter((row) => row.pendingReason === "grounding")
          .filter((row) => !specOf.get(row.mails[0]!)?.garbled),
        "only-a-garbled-mail-waits-on-grounding",
      ).toEqual([]);

      for (const [key, category] of Object.entries(state.categories))
        expect(
          payees.find((payee) => payee.key === key)?.categoryId,
          "the-owners-category-stays",
        ).toEqual(category);
      expect(
        rows.flatMap((row) => {
          const printed = specOf.get(row.mails[0]!)?.item.referenceText ?? null;
          return row.reference === printed ? [] : [{ row: row.reference, printed }];
        }),
        "a-row-keeps-the-reference-its-first-mail-prints",
      ).toEqual([]);

      // Nothing but closes ran, so nothing is owed an answer.
      if (state.closedAt === w.step && state.closes === state.inStep && !locked) {
        w.collect("totals compared");
        expect(live.filter((row) => row.status !== "posted"), "nothing-waits-after-answers").toEqual(
          [],
        );
        for (const direction of ["out", "in"] as const) {
          const total = live
            .filter((row) => row.direction === direction)
            .reduce((value, row) => value + countedAmount(row)!, 0);
          const of = owed.filter((payment) => payment.direction === direction);
          const bound = (payments: Payment[], pick: (...figures: number[]) => number) =>
            payments.reduce(
              (value, payment) =>
                value +
                (frozen.has(payment.id)
                  ? pick(payment.real, payment.estimate)
                  : truth(payment, onRows)),
              0,
            );
          if (!disturbed.size)
            assert(
              total >= bound(of, Math.min) && total <= bound(of, Math.max),
              "totals-equal-the-true-world",
              `${total} against ${bound(of, Math.min)} to ${bound(of, Math.max)}`,
            );
          else {
            assert(
              total <=
                of.reduce((value, { real, estimate }) => value + Math.max(real, estimate), 0),
              "no-money-is-invented",
            );
            const outside = of.filter(({ id }) => !disturbed.has(id));
            assert(total >= bound(outside, Math.min), "no-money-outside-the-corner-is-lost");
          }
        }
        if (refused.length) w.collect("corner: a lock turned away a look-alike");
        if (paired.length) w.collect("corner: two of one sender's mails on one row");
        if (frozen.size) w.collect("a locked row took mail");
      }

      for (const row of live) {
        if (row.alsoSourceIds.length) w.collect("linked");
        if (row.pendingReason) w.collect(`pending ${row.pendingReason}`);
      }
      for (const label of state.labels) w.collect(label);
    },
  });
}
