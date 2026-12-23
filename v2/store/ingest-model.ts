// Recording against a true world of payments. Mail arrives in any order, more than once and
// two at a time, between the Owner's edits and answers. The model knows which payment each
// item of each mail is about, and the Owner it plays answers truthfully.
import { assert, expect, g, generated, host, test, type Choice } from "@anomaly/tear/mbt";
import { Effect, Result } from "effect";
import { taxYear } from "../core/calendar.ts";
import { makeStore, type Edit } from "../core/commit.ts";
import { impliedRate } from "../core/convert.ts";
import { countedAmount } from "../core/flow.ts";
import { answerDuplicate, matchDays } from "../core/match.ts";
import {
  ChangeId,
  type Direction,
  type ExtractedItem,
  type LocalDate,
  type Transaction,
} from "../core/model.ts";
import {
  AiUnreadable,
  CurrentOwner,
  Fx,
  Store,
  type Adapter,
  type Basis,
  type Rate,
} from "../core/services.ts";
import { frankfurterFx, type FxFetch } from "../ingest/fx.ts";
import { attempts, record } from "../ingest/record.ts";
import { settleFx } from "../ingest/settle.ts";
import { item, mail, reading, wib, written } from "../ingest/testing.ts";
import { addCategory, lock, owner, run, type Harness } from "./testing.ts";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;
const lockable = 2025;
/** What the Owner takes off a row that was not all theirs. */
const share = 100_000;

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

const plain = "Bukti transaksi";
const senders = {
  bca: { from: "alerts@bca.co.id", subject: plain },
  mandiri: { from: "info@bankmandiri.co.id", subject: plain },
  shop: { from: "receipts@merchant.example.test", subject: plain },
  // Forwarded by the Owner, so only the subject tells it apart.
  apple: { from: "Owner <kotak@contoh.test>", subject: "Fwd: Your receipt from Apple." },
};
type Sender = keyof typeof senders;

/** The market's rupiah for a dollar, and the bank's for ten: the bank's is the smaller. */
const market = 16_000;
const charged = 158_000;
const fee = 2_500;

const rupiah = (amount: number) => `IDR ${amount.toLocaleString("en-US")}.00`;
const sen = (amount: number) => amount * 100;

/** What one mail says about one payment. */
type MailSpec = {
  readonly id: string;
  /** The message that carries it: its own, or one that carries two payments. */
  readonly message: string;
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
  shown: "rupiahAlert" | "alertStates" | "receiptStates" | "bothStates" | "noneStates";
  /** The bank adds a fee the shop does not print, on its own line or folded into the sum. */
  fee: "line" | "folded" | null;
  /** A mail that writes its time without seconds. */
  coarse: "alert" | "receipt" | null;
  /** The receipt prints a day and no time, and is read this many minutes later. */
  untimed: number | null;
  /** That day is California's, one behind. */
  west: boolean;
  /** Who sends the receipt. */
  from: "shop" | "apple";
  /** A second purchase, on the same bank message. */
  twin: boolean;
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

  // Most tips here match their fare, so that the name is all that tells the receipts apart.
  let amount = kind === "tip" && spec.amount !== 40_000 ? ride!.amount : spec.amount;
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
    // A shop may state a lower figure than the bank took. Alone, its figure is what counts.
    const both = spec.shown === "bothStates";
    if (both) estimate = sen(charged - fee);
    alertShows = spec.shown !== "receiptStates";
    receiptShows = spec.shown === "rupiahAlert" || spec.shown === "receiptStates";
    alert =
      spec.shown === "rupiahAlert" || spec.shown === "noneStates"
        ? { name, amountText: rupiah(charged) }
        : {
            name,
            amountText: "USD 10.00",
            statedIdrText: spec.shown === "alertStates" || both ? stated : null,
          };
    receipt = {
      name: "Awan Rekaan",
      amountText: "USD 10.00",
      statedIdrText: both ? rupiah(charged - fee) : receiptShows ? stated : null,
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
      alert =
        spec.fee === "line"
          ? { ...alert, feeText: rupiah(fee) }
          : { ...alert, amountText: rupiah(amount + fee) };
    }
  }

  // The tip's receipt is the ride's template: most often the same sender, date and time.
  const template =
    kind === "tip" ? ride!.mails.find((each) => each.id.endsWith("-receipt")) : undefined;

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
    const behind = lag !== null && spec.west ? written(at - day).dateText : null;
    if (direction === "in") fields = { ...fields, direction };
    const like = part === "receipt" && spec.skew === 0 ? template : undefined;
    const made: MailSpec = {
      id: `p${n}-${part}`,
      message: `p${n}-${part}`,
      sender: like?.sender ?? sender,
      item: {
        ...time,
        ...(spec.coarse === part ? { timeText: time.timeText.slice(0, 5) } : {}),
        ...(lag === null ? {} : { timeText: null }),
        ...(behind === null ? {} : { dateText: behind }),
        ...fields,
        ...(like ? { dateText: like.item.dateText, timeText: like.item.timeText } : {}),
      },
      ...(like?.lag === undefined ? (lag === null || like ? {} : { lag }) : { lag: like.lag }),
      garbled: spec.garble === part,
      shows,
    };
    mails.push(made);
    if (spec.resend === part)
      mails.push({ ...made, id: `${made.id}-again`, message: `${made.id}-again` });
  };
  const paid = spec.alert ?? (spec.receipt ? null : "bca");
  if (paid) add("alert", paid, { ...alert, ...sure }, late, alertShows);
  if (spec.receipt || !paid)
    add("receipt", spec.from, receipt, kind === "tip" ? 0 : spec.skew, receiptShows);
  return { id: `p${n}`, kind, at, direction, amount, real, estimate, codes, mails };
}

/** What one `pay` adds: a payment, or two that the bank writes about in one message. */
function paymentsFrom(drawn: Spec, earlier: ReadonlyArray<Payment>): Payment[] {
  const n = earlier.length + 1;
  if (!drawn.twin) return [paymentOf(n, drawn, earlier)];
  const both: Spec = {
    ...drawn,
    kind: "shop",
    alert: "bca",
    fee: null,
    resend: drawn.resend === "alert" ? null : drawn.resend,
  };
  const first = paymentOf(n, both, earlier);
  // Another figure, so the model can tell which row each item went to.
  const second = paymentOf(n + 1, { ...both, amount: drawn.amount + 5_000 }, [...earlier, first]);
  const carried = second.mails.map((each) =>
    each.id.endsWith("-alert") ? { ...each, message: `p${n}-alert` } : each,
  );
  return [first, { ...second, mails: carried }];
}

/** What the matcher compares to know a mail it has seen: all of it but the labels. */
const fieldsOf = ({ sender, item: said }: MailSpec) =>
  JSON.stringify([sender, { ...said, suggestedCategoryId: null, categorySure: false }]);

/** Two mails that only the item's name tells apart: a tip and its ride, of one sum. */
const toldByName = (a: MailSpec, b: MailSpec) => {
  const bare = (mail: MailSpec) => fieldsOf({ ...mail, item: { ...mail.item, itemText: null } });
  return (
    a.item.timeText?.length === 8 && a.item.itemText !== b.item.itemText && bare(a) === bare(b)
  );
};

/** The same mail again, with a time to the second. */
const again = (later: MailSpec, held: ReadonlyArray<MailSpec>) =>
  later.item.timeText?.length === 8 && held.some((each) => fieldsOf(each) === fieldsOf(later));

/** Two printed times within an hour, or days at most one apart where a mail prints no time. */
function closeInTime({ item: a }: MailSpec, { item: b }: MailSpec): boolean {
  if (a.timeText && b.timeText)
    return Math.abs(wib(`${a.dateText}T${a.timeText}`) - wib(`${b.dateText}T${b.timeText}`)) <= hour;
  return Math.abs(Date.parse(a.dateText!) - Date.parse(b.dateText!)) <= day;
}

/**
 * Whether a later mail must ask or join at a deleted row that holds `held`, the first of which
 * made it: by proof, as the same sender's mail again, or by equal money close in time.
 */
function asksAgainst(
  later: MailSpec,
  held: ReadonlyArray<MailSpec>,
  codes: ReadonlyArray<string>,
): boolean {
  if (later.garbled) return false;
  if (held.some((each) => fieldsOf(each) === fieldsOf(later))) return true;
  // Two stated rupiah that differ are not the same money.
  const sameFigure = (each: MailSpec) =>
    !later.item.feeText &&
    !each.item.feeText &&
    each.item.amountText === later.item.amountText &&
    (!later.item.statedIdrText ||
      !each.item.statedIdrText ||
      each.item.statedIdrText === later.item.statedIdrText);
  if (held.some((each) => each.sender === later.sender)) return false;
  if (held[0] && closeInTime(later, held[0]) && sameFigure(held[0])) return true;
  // Another sender's mail with the same code and the same figure.
  return (
    held.some(
      (each) =>
        sameFigure(each) &&
        codes.some(
          (code) =>
            prints(each, code) &&
            prints(later, code) &&
            (each.item.referenceText === code || later.item.referenceText === code),
        ),
    )
  );
}

const prints = (mail: MailSpec, code: string) =>
  mail.item.referenceText === code || mail.item.name.includes(code);

/**
 * Whether a mail still to come is known for the row's after the Owner changes its money or its
 * day: the same mail to the second, or another sender's with a code the row's mail prints.
 */
const knows = (later: MailSpec, held: ReadonlyArray<MailSpec>, codes: ReadonlyArray<string>) =>
  !later.garbled &&
  (again(later, held) ||
    (held.every((each) => each.sender !== later.sender) &&
      held.some((each) => codes.some((code) => prints(each, code) && prints(later, code)))));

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
  payment.mails.flatMap((mail) => (mail.item.timeText?.length === 8 ? [fieldsOf(mail)] : []));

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
  const dates = payment.mails.map((each) => Date.parse(each.item.dateText!));
  if (untimed && Math.max(...dates) - Math.min(...dates) > day)
    return "a receipt with California's date, and its alert past midnight";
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
type Delivery = { message: string; sender: Sender; parts: ReadonlyArray<MailSpec>; at: number };
type Deletion = { id: string; messages: string[]; payment: string };
/** A change the Owner made to a row, and what they set. */
type Change = {
  id: string;
  messages: string[];
  payment: string;
  what: "money" | "day" | "rate";
  /** Sen for money and rate, an instant for a day. */
  value: number;
  /** The Owner typed the rate and left the row waiting. */
  waits?: boolean;
};
/** The true world, as far as the Owner knows it. */
type World = { payments: Payment[] };

type Act =
  | { op: "pay"; spec: Spec }
  | { op: "deliver"; entry: Delivery; pace: Pace }
  | { op: "categorize"; key: string; category: string; pace: Pace }
  | { op: "delete"; row: Deletion }
  | { op: "edit"; change: Change; pace: Pace }
  | { op: "lock"; locked: boolean }
  | { op: "undo"; change: number }
  | { op: "market"; up: boolean }
  | { op: "settle"; pace: Pace }
  | { op: "reconnect"; pace: Pace }
  | { op: "answer"; row: string; world: World; onto: boolean }
  | { op: "close"; world: World; order: number };

type Reply = {
  readonly outcome: string;
  readonly change?: number;
  /** Why answers had to name the row to keep. */
  readonly overrides?: ReadonlyArray<string>;
  /** An answer said "same payment" about a row the Owner had deleted. */
  readonly struckAgain?: boolean;
  /** An answer said "same payment" as a row that still waited. */
  readonly onto?: boolean;
  /** Parts that landed while the year was locked. */
  readonly shut?: ReadonlyArray<string>;
  /** How far the head moved under a delivery that gave up. */
  readonly moved?: number;
  /** Sources a delivery left behind after its connection went. */
  readonly left?: number;
};

type App = {
  readonly harness: Harness;
  readonly ownerId: string;
  readonly sources: string[];
  /** The payment the Owner struck with each delete that stands. They know it at once. */
  readonly struck: Map<number, string>;
  /** The changes to rows that stand, by change number. */
  readonly changed: Map<number, Change>;
  readonly rates: Map<string, Rate>;
  connection: string;
  connections: number;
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
function paced(
  app: App,
  [beforeRead, beforeLoad, beforeAppend]: Pace,
  read: (basis: Basis) => void = () => {},
): Adapter {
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
    basis: () =>
      queued(beforeRead, () => adapter.basis()).pipe(
        Effect.tap((basis) => Effect.sync(() => read(basis))),
      ),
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
  read?: (basis: Basis) => void,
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
        Effect.provideService(Store, makeStore(paced(app, pace, read))),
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

/** The messages, each with the parts it carries in the order it lists them. */
function deliveries(payments: ReadonlyArray<Payment>): Delivery[] {
  const messages = new Map<string, { sender: Sender; parts: MailSpec[]; at: number }>();
  for (const payment of payments)
    for (const part of payment.mails) {
      const at = payment.at + (part.lag ?? 0) * minute;
      const found = messages.get(part.message);
      if (found) found.parts.push(part);
      else messages.set(part.message, { sender: part.sender, parts: [part], at });
    }
  return [...messages].map(([message, rest]) => ({ message, ...rest }));
}

const paymentsOf = (payments: ReadonlyArray<Payment>) =>
  new Map(payments.flatMap((payment) => payment.mails.map((each) => [each.id, payment.id])));

/** Rows with the parts behind them, in place of whole messages. */
function parted(rows: ReadonlyArray<Row>, payments: ReadonlyArray<Payment>): Row[] {
  const carried = new Map(deliveries(payments).map((each) => [each.message, each.parts]));
  const about = paymentsOf(payments);
  const amounts = new Map(
    payments.flatMap((payment) => payment.mails.map((each) => [each.id, sen(payment.amount)])),
  );
  const maker = (row: Row) => {
    const parts = carried.get(row.mails[0]!);
    return parts ? parts[parts.length === 1 ? 0 : row.itemIndex]!.id : row.mails[0]!;
  };
  // An item that made a live row did not also join another. A deleted one may have moved.
  const made = new Set(rows.filter((row) => row.deletedAt === null).map(maker));
  return rows.map((row) => ({
    ...row,
    mails: row.mails.flatMap((message, at) => {
      if (at === 0) return [maker(row)];
      const parts = carried.get(message);
      if (!parts) return [message];
      if (parts.length === 1) return [parts[0]!.id];
      // A later message of two: the item of the row's payment, or with its figure.
      const free = parts.filter((part) => !made.has(part.id));
      const own = free.filter((part) => about.get(part.id) === about.get(maker(row)));
      const fitting = own.length
        ? own
        : free.filter((part) => amounts.get(part.id) === row.money.amount);
      return (fitting.length ? fitting : free).map((part) => part.id);
    }),
  }));
}

const question = (row: Transaction) =>
  row.pendingReason === "duplicate" || row.pendingReason === "grounding";

/** What a payment should count, given which of its mails the record holds. */
const truth = (payment: Payment, held: ReadonlySet<string>) =>
  payment.mails.some((each) => each.shows && held.has(each.id)) ? payment.real : payment.estimate;

const rupiahOf = (row: Transaction) =>
  row.money.currency === "IDR" ? row.money.amount : (row.idr?.amount ?? null);

const priceOf = (row: Transaction) =>
  row.money.currency === "IDR" ? "rupiah" : `foreign at ${row.idr?.rateSource ?? "no rate"}`;

/** Why the row the Owner must keep is not the one kept by default. */
function whyNot(usual: Transaction, wanted: Transaction, changed: ReadonlySet<string>) {
  if (changed.has(wanted.id)) return "the Owner changed the other row";
  const [a, b] = [rupiahOf(usual) ?? 0, rupiahOf(wanted) ?? 0];
  const size = a > b ? "more" : a < b ? "less" : "as much";
  return `${priceOf(usual)} with ${size} rupiah over ${priceOf(wanted)}`;
}

/** The figure the Owner typed for a payment, by the last change that stands. */
const typed = (
  changes: Iterable<Pick<Change, "payment" | "what" | "value">>,
  payment: string,
) =>
  [...changes].findLast((each) => each.payment === payment && each.what !== "day")?.value;

async function headOf(app: App) {
  return (await inTurn(app, () => run(app.ownerId, app.harness.adapter.basis()))).head;
}

/**
 * The Owner answers one question and knows the truth. A pending row that stands for a
 * payment no other row counts is another payment. Any other is the same as the row that
 * counts it, and the Owner keeps the one they changed, or the one with the true figure.
 */
async function answer(app: App, { payments }: World, id: string | null, onto: boolean) {
  const about = paymentsOf(payments);
  const seen = await read(app);
  const { head, locked } = seen;
  const rows = parted(seen.rows, payments);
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
  const closed = (row: Row) => locked && taxYear(row.occurredAt, "WIB") === lockable;
  const rowsChanged = (day: boolean) =>
    new Set(
      [...app.changed.values()].flatMap((each) => ((each.what === "day") === day ? [each.id] : [])),
    );
  const [changed, moved] = [rowsChanged(false), rowsChanged(true)];
  const overrides: string[] = [];
  const waiting =
    onto && mine.length && pending.pendingReason === "duplicate"
      ? live.find(
          (row) =>
            row.id !== pending.id &&
            row.pendingReason === "duplicate" &&
            heldBy(row).some((payment) => mine.includes(payment)),
        )
      : undefined;

  /** "Same payment", naming the row to keep when only one of the two is right. */
  const same = (sameAs: Row, payment: string) => {
    const onRows = new Set(rows.flatMap((row) => row.mails));
    const want =
      typed(app.changed.values(), payment) ??
      truth(payments.find((each) => each.id === payment)!, onRows);
    const pair = [pending, sameAs];
    const touched = pair.filter((row) => changed.has(row.id));
    const fitting = touched.length ? touched : pair.filter((row) => rupiahOf(row) === want);
    // Money decides first. Between two right figures, the day the Owner set.
    const keep =
      fitting.length === 1 ? fitting[0] : fitting.find((row) => moved.has(row.id));
    if (keep && !closed(sameAs)) {
      const [usual] = answerDuplicate(pending, { sameAs }, context);
      // The default deletes one of the two. The other is what it keeps.
      if (usual?.op === "set" && usual.entity === "transaction" && usual.id === keep.id)
        overrides.push(whyNot(pair.find((row) => row.id !== keep.id)!, keep, changed));
    }
    return answerDuplicate(pending, { sameAs, ...(keep ? { keep } : {}) }, context);
  };

  let edits: ReadonlyArray<Edit>;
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
  } else if (waiting) {
    edits = same(waiting, heldBy(waiting).find((payment) => mine.includes(payment))!);
  } else if (count([...counted, pending]).size > before.size) {
    edits = answerDuplicate(pending, "another", context);
  } else {
    const [rowId, paymentId] = [...before].find(([, payment]) => mine.includes(payment))!;
    edits = same(counted.find((row) => row.id === rowId)!, paymentId);
  }
  const result = await commit(app, edits, [0, 0, 0], head);
  return { result, head, overrides, struckAgain, onto: waiting !== undefined };
}

async function deliver(app: App, { message, sender, parts, at }: Delivery, pace: Pace) {
  const id = `s${++app.delivered}`;
  app.sources.push(id);
  const items = junk.includes(message) ? [] : parts.map((part) => item({ ...part.item }));
  const reads =
    message === unreadable
      ? new AiUnreadable({ reason: "refused" })
      : reading(
          items,
          parts.flatMap((part, index) => (part.garbled ? [items[index]!.amountText] : [])),
        );
  const { from, subject } = senders[sender];
  const before = await headOf(app);
  /** Whether the year was locked at the read the commit landed on. */
  let shut = false;
  const result = await provided(
    app,
    pace,
    record(
      {
        source: mail(message, from, at, subject),
        reading: reads,
        ids: { source: id, transaction: (index) => `${id}-${index}` },
      },
      app.connection,
    ),
    (basis) => {
      shut = basis.taxYears.some((year) => year.lockedAt !== null);
    },
  );
  const outcome: string = Result.isFailure(result) ? result.failure._tag : result.success;
  return {
    outcome,
    shut: outcome === "recorded" && shut ? parts.map((part) => part.id) : [],
    moved: outcome === "Conflict" ? (await headOf(app)) - before : 0,
    left:
      outcome === "GuardFailed"
        ? (await inTurn(app, () => run(app.ownerId, app.harness.adapter.sourcesById([id])))).length
        : 0,
  };
}

/**
 * The rest of the mail arrives, then the Owner answers every question. What loses a race is
 * tried again, as the queue and the Owner would. A race nobody ran is an error.
 */
async function close(app: App, world: World, order: number): Promise<Reply> {
  app.up = true;
  const unlocked = await commit(app, [lock(lockable, null)]);
  if (Result.isFailure(unlocked)) return { outcome: unlocked.failure._tag };
  const all = deliveries(world.payments);
  const shop = (entry: Delivery) => (entry.sender === "shop" || entry.sender === "apple" ? 1 : 0);
  const ordered = [
    all,
    all.toReversed(),
    all.toSorted((a, b) => shop(a) - shop(b)),
    all.toSorted((a, b) => shop(b) - shop(a)),
  ][order]!;
  const shut: string[] = [];
  for (const entry of ordered) {
    let delivered = false;
    for (let tries = 0; tries < 20 && !delivered; tries++) {
      const reply = await deliver(app, entry, [0, 0, 0]);
      shut.push(...reply.shut);
      delivered = reply.outcome === "recorded" || reply.outcome === "already";
      if (reply.outcome === "Conflict" && reply.moved < attempts)
        return { outcome: "a Conflict with too little moved" };
      if (!delivered && reply.outcome !== "Conflict" && reply.outcome !== "GuardFailed")
        return { outcome: reply.outcome };
    }
    if (!delivered) return { outcome: `${entry.message} never landed` };
  }

  const overrides: string[] = [];
  let struckAgain = false;
  let asking = true;
  for (let asked = 0; asked < 100 && asking; asked++) {
    const answered = await answer(app, world, null, false);
    asking = answered !== null;
    if (!answered) continue;
    const { result } = answered;
    if (Result.isSuccess(result)) {
      overrides.push(...answered.overrides);
      struckAgain ||= answered.struckAgain;
      continue;
    }
    // Both mean someone else wrote: the Owner reads again.
    const { _tag } = result.failure;
    if (_tag !== "Conflict" && _tag !== "YearLocked") return { outcome: _tag };
    if ((await headOf(app)) === answered.head) return { outcome: `${_tag} with nothing moved` };
  }
  if (asking) return { outcome: "still asking" };

  for (let round = 0; round < 20; round++) {
    const before = await headOf(app);
    const result = await provided(app, [0, 0, 0], settleFx(100));
    if (Result.isSuccess(result)) {
      if (result.success.settled === 0)
        return { outcome: "closed", shut, overrides, struckAgain };
    } else if (result.failure._tag !== "Conflict") return { outcome: result.failure._tag };
    else if ((await headOf(app)) - before < attempts)
      return { outcome: "a Conflict with too little moved" };
  }
  return { outcome: "never settled" };
}

async function act(app: App, action: Act): Promise<Reply> {
  switch (action.op) {
    case "pay":
      return { outcome: "paid" };
    case "deliver":
      return deliver(app, action.entry, action.pace);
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
      const { id, messages } = action.row;
      const row = rows.find((each) => each.id === id);
      if (!row || row.deletedAt !== null || !row.mails.every((each) => messages.includes(each)))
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
    case "edit": {
      const { head, rows } = await read(app);
      const { id, messages, what, value } = action.change;
      const row = rows.find((each) => each.id === id);
      if (!row || row.deletedAt !== null || !row.mails.every((each) => messages.includes(each)))
        return { outcome: "moved" };
      const set =
        what === "money"
          ? { money: { amount: value as never, currency: "IDR" } }
          : what === "day"
            ? { occurredAt: value }
            : {
                ...(action.change.waits ? {} : { status: "posted" as const, pendingReason: null }),
                idr: {
                  amount: value as never,
                  rate: impliedRate(row.money, value as never)!,
                  rateDate: "2026-06-10" as LocalDate,
                  rateSource: "owner" as const,
                },
              };
      const edited = replied(
        await commit(app, [{ op: "set", entity: "transaction", id, set }], action.pace, head),
      );
      if (edited.change !== undefined) app.changed.set(edited.change, action.change);
      return edited;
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
      if (Result.isSuccess(result)) {
        app.struck.delete(action.change);
        app.changed.delete(action.change);
      }
      return replied(result);
    }
    case "market":
      app.up = action.up;
      return { outcome: "set" };
    case "settle": {
      const result = await provided(app, action.pace, settleFx());
      return { outcome: Result.isFailure(result) ? result.failure._tag : "settled" };
    }
    case "reconnect": {
      const [first, second] = action.pace;
      await pause(first);
      await inTurn(app, async () => app.harness.disconnectGmail(app.ownerId));
      await pause(second);
      const connection = `${app.ownerId}:g${++app.connections}`;
      // Another reconnect may have landed in between, and an Owner has one connection.
      await inTurn(app, async () => {
        await app.harness.disconnectGmail(app.ownerId);
        await app.harness.connectGmail(app.ownerId, connection);
        app.connection = connection;
      });
      return { outcome: "reconnected" };
    }
    case "answer": {
      const answered = await answer(app, action.world, action.row, action.onto);
      if (!answered) return { outcome: "gone" };
      const { result, overrides, struckAgain, onto } = answered;
      const reply = replied(result);
      return reply.change === undefined ? reply : { ...reply, overrides, struckAgain, onto };
    }
    case "close":
      return close(app, action.world, action.order);
  }
}

type Owned = {
  change: number;
  undo: { key: string; was: string | null } | { payment: string } | { row: string } | null;
};

type State = World & {
  delivered: string[];
  /** Whether the Owner has merged or posted rows by hand. */
  answered: boolean;
  struck: string[];
  /** The changes to rows that stand, oldest first. */
  changed: Array<Change & { change: number }>;
  /** Parts that landed while the year was locked. */
  shut: string[];
  /** Whether the connection changed in the current step. */
  reconnected: boolean;
  /** Payments with mail that reached a locked row, which took no figure from it. */
  frozen: string[];
  /** Each mail on each row after the last step. */
  seen: string[];
  /** Whether the lock changed in the current step. */
  relocked: boolean;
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
      await harness.connectGmail(ownerId, `${ownerId}:g0`);
      await run(
        ownerId,
        makeStore(harness.adapter).commit(owner, [addCategory("c1"), addCategory("c2")]),
      );
      return {
        harness,
        ownerId,
        sources: [],
        struck: new Map(),
        changed: new Map(),
        rates: new Map(),
        connection: `${ownerId}:g0`,
        connections: 0,
        up: true,
        delivered: 0,
        // After every payment of the world.
        clock: wib("2026-08-01T00:00:00"),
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
      changed: [],
      shut: [],
      reconnected: false,
      frozen: [],
      seen: [],
      relocked: false,
      answered: false,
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
      "read a tip and its ride that differ by name alone": 1,
      "paid refund": 3,
      "paid abroad": 10,
      "paid two stated figures": 1,
      "paid untimed": 10,
      "paid folded fee": 3,
      "a typed rate left waiting": 0.2,
      "paid twin": 5,
      "paid forwarded": 10,
      "edit written": 5,
      "deliver GuardFailed": 0.5,
      "answered onto a waiting row": 0.5,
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
              "tip",
              "tip",
              "bill",
              "abroad",
              "abroad",
              "market",
              "refund",
            ]),
            merchant: g.element<Spec["merchant"]>(["Rekaan", "Rekaan", "Khayalan"]),
            amount: g.element([25_000, 25_000, 25_000, 30_000, 40_000]),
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
              "bothStates",
            ]),
            fee: g.element<Spec["fee"]>([null, null, null, null, "line", "folded"]),
            coarse: g.element<Spec["coarse"]>([null, null, null, "alert", "receipt"]),
            untimed: g.element([null, null, null, 0, 600]),
            west: g.element([false, false, true]),
            from: g.element<Spec["from"]>(["shop", "shop", "shop", "apple"]),
            twin: g.element([false, false, false, false, false, true]),
            resend: g.element<Spec["resend"]>([null, null, "alert", "receipt"]),
            garble: g.element<Spec["garble"]>([null, null, null, null, null, "alert", "receipt"]),
            skew: g.element([0, 0, 3]),
          }),
        }),
        4,
      );
      const choices: Choice<Act>[] = [pay, close];
      const mails = deliveries(state.payments);
      const trash: Delivery[] = junk.map((id) => {
        const part = { id, message: id, sender: "bca" as const, item: { name: id } };
        return {
          message: id,
          sender: "bca",
          parts: [{ ...part, garbled: false, shows: false }],
          at: days.june,
        };
      });
      const seen = (entry: Delivery) =>
        entry.parts.every((part) => state.delivered.includes(part.id));
      const delivery = (label: string, from: Delivery[], weight: number) =>
        generated<Act>(
          label,
          g.object({ op: g.constant("deliver" as const), entry: g.element(from), pace }),
          weight,
        );
      const waiting = mails.filter((entry) => !seen(entry));
      if (waiting.length)
        choices.push(
          delivery("deliver", waiting, 14),
          generated<Act>(
            "reconnect",
            g.object({ op: g.constant("reconnect" as const), pace }),
            1,
          ),
        );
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
              onto: g.element([false, true]),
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

      const about = paymentsOf(state.payments);
      const rows = parted(snapshot.rows, state.payments);
      const carried = new Set(
        deliveries(state.payments).flatMap(({ parts }) =>
          parts.length > 1 ? parts.map((part) => part.id) : [],
        ),
      );
      /** The live rows that are all one payment, with the mail of it that is not on them. */
      const whole = rows.flatMap((row) => {
        if (row.deletedAt !== null) return [];
        const payment = state.payments.find((entry) => entry.id === about.get(row.mails[0]!));
        if (!payment) return [];
        const own = payment.mails.map(({ id }) => id);
        if (!row.mails.every((id) => own.includes(id))) return [];
        const held = row.mails.map((id) => payment.mails.find((each) => each.id === id)!);
        const missing = payment.mails.filter(({ id }) => !row.mails.includes(id));
        const alone = groupOf(payment, state.payments).length === 1;
        const messages = payment.mails.map((each) => each.message);
        const holders = rows.filter(
          (other) => other.deletedAt === null && other.mails.some((id) => own.includes(id)),
        ).length;
        return [{ row, payment, held, missing, alone, messages, holders }];
      });

      // Excluded by name, "a source without proof after its row was deleted": the Owner
      // deletes a row only when every mail that is not on it must ask at it.
      const deletable = whole.flatMap(({ row, payment, held, missing, alone, messages }) => {
        if (row.status !== "posted") return [];
        if (missing.length && state.changed.some((each) => each.id === row.id)) return [];
        // Once one mail of a sender is in, only a copy to the second proves the next.
        const proves = (later: MailSpec) =>
          (later.item.timeText?.length === 8 ||
            missing.every((other) => other === later || other.sender !== later.sender)) &&
          asksAgainst(later, held, alone ? payment.codes : []);
        return missing.every(proves) ? [{ id: row.id, messages, payment: payment.id }] : [];
      });
      if (deletable.length)
        choices.push(
          generated<Act>(
            "delete",
            g.object({ op: g.constant("delete" as const), row: g.element(deletable) }),
            3,
          ),
        );

      // Excluded by name, "a mail that no longer looks like the row the Owner changed": money
      // and day change only on the one row of a payment with no look-alike, when every mail
      // still to come is known for it, and a day stays near enough for them to find the row.
      const changes: Change[] = whole.flatMap(
        ({ row, payment, held, missing, alone, messages, holders }): Change[] => {
          const base = { id: row.id, messages, payment: payment.id };
          if (row.money.currency !== "IDR")
            return row.status === "posted" || row.pendingReason === "fx"
              ? [false, true].map((waits) => ({
                  ...base,
                  what: "rate" as const,
                  value: payment.real,
                  waits,
                }))
              : [];
          if (row.status !== "posted" || !alone || holders !== 1) return [];
          if (row.mails.some((id) => carried.has(id))) return [];
          if (!missing.every((later) => knows(later, held, payment.codes))) return [];
          const days = [row.occurredAt + day, row.occurredAt - day].filter(
            (value) => !missing.length || Math.abs(value - payment.at) <= day + 12 * hour,
          );
          return [
            { ...base, what: "money" as const, value: row.money.amount - share },
            ...days.map((value) => ({ ...base, what: "day" as const, value })),
          ];
        },
      );
      if (changes.length)
        choices.push(
          generated<Act>(
            "edit",
            g.object({ op: g.constant("edit" as const), change: g.element(changes), pace }),
            3,
          ),
        );
      // Rare among the rest, so it gets a choice of its own.
      const unpriced = new Set(
        snapshot.rows.filter((row) => row.pendingReason === "fx").map((row) => row.id),
      );
      const typing = changes.filter((each) => each.waits && unpriced.has(each.id));
      if (typing.length)
        choices.push(
          generated<Act>(
            "type a rate",
            g.object({ op: g.constant("edit" as const), change: g.element(typing), pace }),
            12,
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
        const { locked } = w.snapshots.store;
        const rows = parted(w.snapshots.store.rows, state.payments);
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
        state.reconnected = false;
      }
      if (action.op === "reconnect") state.reconnected = true;
      if (action.op === "lock") state.relocked = true;
      state.inStep++;
      if (action.op === "close") state.closes++;
      if (action.op === "pay") {
        const made = paymentsFrom(action.spec, state.payments);
        const opened = made
          .map((payment, at) => corner(payment, [...state.payments, ...made.slice(0, at)]))
          .find((name) => name !== null);
        if (opened) state.labels.push(`excluded: ${opened}`);
        else {
          state.payments.push(...made);
          for (const payment of made) {
            state.labels.push(`paid ${payment.kind}`);
            if (payment.mails.some((each) => each.lag !== undefined))
              state.labels.push("paid untimed");
            if (payment.kind === "shop" && !action.spec.twin && action.spec.fee === "folded")
              state.labels.push("paid folded fee");
            if (payment.mails.some((each) => each.sender === "apple"))
              state.labels.push("paid forwarded");
          }
          if (made.length > 1) state.labels.push("paid twin");
          if (made.some((each) => new Set(each.mails.flatMap((m) => m.item.statedIdrText || [])).size > 1))
            state.labels.push("paid two stated figures");
        }
      }
      w.hosts.store.send(action);
    },

    reply(w, sent, reply) {
      const action = sent.action as Act;
      const { outcome, change, overrides, struckAgain, onto, shut, moved, left } = reply as Reply;
      const state = w.state;
      assert(outcome !== "StoreError", "no-store-error", `${action.op} hit a StoreError`);
      for (const why of overrides ?? []) state.labels.push(`override: ${why}`);
      if (struckAgain) state.labels.push("a deleted row asked");
      if (onto) state.labels.push("answered onto a waiting row");
      state.shut.push(...(shut ?? []));
      if (action.op === "deliver") {
        const { message, parts } = action.entry;
        state.labels.push(`deliver ${outcome}`);
        if (state.inStep > 1) state.labels.push("a delivery beside another action");
        // Given up: only to writes that went first. The queue delivers it again.
        if (outcome === "Conflict")
          return assert(moved! >= attempts, "a-delivery-gives-up-only-to-other-writes", `${moved}`);
        if (outcome === "GuardFailed") {
          assert(state.reconnected, "a-delivery-fails-its-guard-only-when-disconnected", message);
          return assert(left === 0, "a-disconnect-leaves-nothing-half-written", message);
        }
        assert(
          outcome === "recorded" || outcome === "already",
          "every-mail-is-recorded",
          `${message} ended as ${outcome}`,
        );
        if (!junk.includes(message))
          for (const { id } of parts) if (!state.delivered.includes(id)) state.delivered.push(id);
        return;
      }
      if (action.op === "close") {
        assert(outcome === "closed", "the-owner-can-answer-everything", `close ended as ${outcome}`);
        state.closedAt = w.step;
        state.answered = true;
        for (const { parts } of deliveries(action.world.payments))
          for (const { id } of parts) if (!state.delivered.includes(id)) state.delivered.push(id);
        state.labels.push("close closed");
        return;
      }
      if (["lock", "delete", "edit", "categorize", "undo", "answer"].includes(action.op))
        state.labels.push(`${action.op} ${outcome}`);
      if (change === undefined) return;
      if (action.op === "lock") state.edits.push({ change, undo: null });
      if (action.op === "edit") {
        const { change: asked } = action;
        if (asked.waits && w.snapshots.store.rows.find(({ id }) => id === asked.id)?.pendingReason)
          state.labels.push("a typed rate left waiting");
        state.changed.push({ ...asked, change });
        state.edits.push({ change, undo: { row: action.change.id } });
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
        if ("row" in undo)
          state.changed = state.changed.filter((each) => each.change !== action.change);
        else if ("payment" in undo)
          state.struck = state.struck.filter((id) => id !== undo.payment);
        else if (undo.was === null) delete state.categories[undo.key];
        else state.categories[undo.key] = undo.was;
      }
    },

    check(w) {
      const state = w.state;
      const { payees, locked } = w.snapshots.store;
      const rows = parted(w.snapshots.store.rows, state.payments);
      const about = paymentsOf(state.payments);
      const specOf = new Map(
        state.payments.flatMap((payment) => payment.mails.map((each) => [each.id, each])),
      );
      const onRows = new Set(rows.flatMap((row) => row.mails));
      const live = rows.filter((row) => row.deletedAt === null);
      const byId = new Map(state.payments.map((payment) => [payment.id, payment]));
      const paymentsOn = (mails: ReadonlyArray<string>) => [
        ...new Set(mails.flatMap((id) => about.get(id) ?? [])),
      ];

      // Read, and on no row: only mail dated in the year, read while it was locked, may be.
      const turnedAway = state.delivered.filter((id) => !onRows.has(id));
      expect(
        turnedAway.filter(
          (id) =>
            !(
              state.shut.includes(id) &&
              specOf.get(id)!.item.dateText!.startsWith(String(lockable))
            ),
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
      // And "a look-alike came after the Owner changed a row".
      const changedMoney = state.changed.filter((each) => each.what !== "rate");
      const disturbed = new Set([
        ...refused,
        ...lookAlikes(paired),
        ...lookAlikes(changedMoney.map((each) => each.payment)),
      ]);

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
      // The last change to each field of each row stands while the row does.
      const standing = new Map(state.changed.map((each) => [`${each.id} ${each.what}`, each]));
      expect(
        [...standing.values()].filter(({ id, what, value }) => {
          const row = live.find((each) => each.id === id);
          if (!row) return false;
          if (what === "money") return row.money.amount !== value;
          if (what === "day") return row.occurredAt !== value;
          return row.idr?.amount !== value || row.idr.rateSource !== "owner";
        }),
        "the-owners-edit-stays",
      ).toEqual([]);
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
                (typed(state.changed, payment.id) ??
                  (frozen.has(payment.id)
                    ? pick(payment.real, payment.estimate)
                    : truth(payment, onRows))),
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

      const receipts = state.payments.flatMap((payment) =>
        payment.mails.filter(({ id }) => state.delivered.includes(id) && onRows.has(id)),
      );
      if (receipts.some((one) => receipts.some((other) => toldByName(one, other))))
        w.collect("read a tip and its ride that differ by name alone");

      for (const row of live) {
        if (row.alsoSourceIds.length) w.collect("linked");
        if (row.pendingReason) w.collect(`pending ${row.pendingReason}`);
      }
      for (const label of state.labels) w.collect(label);
    },
  });
}
