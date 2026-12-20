import { readCategories } from "./category-book";
import { defaultPolicy, spendingPolicy, type SpendingPolicy } from "../domain/spendingPolicy";
import { generalSubject } from "../domain/gmail";
import { ignoreEvents, type Track } from "./analytics";
import { HttpError } from "./errors";
import { reportParseFailure } from "./sentry";
import { readPolicy } from "./spending-policy";
import type { D1Database } from "@cloudflare/workers-types";
import {
  compareSpending,
  comparisonWindow,
  spendingSummary,
  shiftDate,
} from "../domain/spendingSummary";
import { evaluateAlert } from "../domain/alertRules";
import { buildPeriodReport, periodWindow, rangeWindow, type ExportPeriod } from "../domain/export";
import type { EmailPayload } from "../domain/emailPayload";
import { grabBookingCode, grabTrip, type GrabTrip } from "../domain/grab";
import {
  createGroupSuggester,
  resolveCategories,
  type CategoryHints,
} from "../domain/groupSuggestion";
import type { GroupId } from "../domain/groups";
import type { InboundEmail, ParseStatus, Transaction } from "../domain/model";
import { parseAttempt, type ParsedGrabReceipt } from "../domain/parsers";
import { monthOverview, type MonthPeriod } from "../domain/monthOverview";
import { payeeKey } from "../domain/payee";
import { GroupChanges } from "./group-changes";
import {
  defaultPreferences,
  readPreferencesInput,
  type OwnerPreferences,
  type PreferencesInput,
} from "../domain/preferences";
import {
  jakartaDate,
  monthEnd,
  monthStart,
  shiftMonth,
  summarizePayee,
  summarizeTrends,
} from "../domain/spendingRules";

type RecordContext = {
  payees: Map<string, GroupId>;
  hints: CategoryHints;
  earliestMonth: string | null;
  rules: SpendingPolicy;
};
type TransactionRow = Omit<Transaction, "reference" | "bankTransfer" | "incoming"> & {
  reference: string | null;
  bankTransfer: number;
  incoming: number;
};
type EmailRow = Omit<InboundEmail, "parse"> & { parse: string };
type PayeeRow = { name: string; group: GroupId };
type RepeatingEnd = { name: string; currency: string; lastPaidAt: number };
export type PushSubscription = { endpoint: string; p256dh: string; auth: string };

const transactionFields =
  "_id, _creationTime, emailId, amountMinor, currency, direction, counterparty, occurredAt, parserId, reference, bankTransfer, incoming";
const emailFields = '_id, _creationTime, gmailMessageId, "from", subject, receivedAt, parse';

type ReportRequest = (
  { period: ExportPeriod; anchorDate: string } | { from: string; through: string }
) & {
  today?: string;
};

// The MCP client sees only an HttpError message; a RangeError would read as a server fault.
function reportWindow(request: ReportRequest, today: string) {
  try {
    return "period" in request
      ? periodWindow(request.period, request.anchorDate, today)
      : rangeWindow(request.from, request.through, today);
  } catch (error) {
    if (error instanceof RangeError) throw new HttpError(400, error.message);
    throw error;
  }
}

function parseStatus(json: string): ParseStatus {
  const value: unknown = JSON.parse(json);
  if (typeof value === "object" && value !== null && "status" in value) {
    if (value.status === "unrecognized") return { status: value.status };
    if (
      value.status === "parsed" &&
      "transactionId" in value &&
      typeof value.transactionId === "string"
    )
      return { status: value.status, transactionId: value.transactionId };
    if (
      value.status === "grabReceipt" &&
      "grabReceiptId" in value &&
      typeof value.grabReceiptId === "string"
    )
      return { status: value.status, grabReceiptId: value.grabReceiptId };
    if (value.status === "failed" && "reason" in value && typeof value.reason === "string")
      return { status: value.status, reason: value.reason };
  }
  throw new Error("Invalid stored parse status.");
}

export class Ledger {
  constructor(
    private readonly db: D1Database,
    private readonly userId: string,
    private readonly track: Track = ignoreEvents,
  ) {}

  async alert(now: number) {
    const month = jakartaDate(now).slice(0, 7);
    const [{ rules }, transactions, { payees, hints }] = await Promise.all([
      readPolicy(this.db, this.userId),
      this.transactions(monthStart(shiftMonth(month, -6)), monthEnd(month)),
      this.categories(),
    ]);
    return evaluateAlert(transactions, payees, now, rules, hints);
  }

  async preferences(): Promise<OwnerPreferences> {
    const row = await this.db
      .prepare("SELECT groups FROM ownerPreferences WHERE userId = ?")
      .bind(this.userId)
      .first<{ groups: string }>();
    if (row === null) return { ...defaultPreferences, groups: [...defaultPreferences.groups] };
    const groups: unknown = JSON.parse(row.groups);
    const input = readPreferencesInput({ groups });
    if (input === null) throw new Error("Invalid stored preferences.");
    return { ...input, onboarded: true };
  }

  async savePreferences(input: PreferencesInput): Promise<OwnerPreferences> {
    await this.db
      .prepare(
        "INSERT INTO ownerPreferences (userId, groups) VALUES (?, ?) ON CONFLICT (userId) DO UPDATE SET groups = excluded.groups",
      )
      .bind(this.userId, JSON.stringify(input.groups))
      .run();
    return { ...input, onboarded: true };
  }

  private async transactions(from?: number, through?: number, name?: string) {
    const statement =
      name !== undefined
        ? this.db
            .prepare(
              `SELECT ${transactionFields} FROM liveTransactions WHERE userId = ? AND payeeKey = ? ORDER BY occurredAt DESC`,
            )
            .bind(this.userId, name)
        : this.db
            .prepare(
              `SELECT ${transactionFields} FROM liveTransactions WHERE userId = ? AND occurredAt >= ? AND occurredAt < ? ORDER BY occurredAt`,
            )
            .bind(this.userId, from ?? 0, through ?? 8.64e15);
    const { results } = await statement.all<TransactionRow>();
    return results.map(({ reference, bankTransfer, incoming, ...transaction }): Transaction => ({
      ...transaction,
      ...(reference === null ? {} : { reference }),
      ...(incoming === 1 ? { incoming: true } : {}),
      ...(bankTransfer === 1 ? { bankTransfer: true } : {}),
    }));
  }

  async payees() {
    const { results } = await this.db
      .prepare('SELECT name, "group" FROM payees WHERE userId = ?')
      .bind(this.userId)
      .all<PayeeRow>();
    return new Map(results.map(({ name, group }) => [name, group]));
  }

  categories() {
    return readCategories(this.db, this.userId);
  }

  private async historyContext() {
    const row = await this.db
      .prepare(
        `SELECT (SELECT MIN(occurredAt) FROM liveTransactions WHERE userId = ?1) AS occurredAt,
      (SELECT rules FROM ownerSpendingRules WHERE userId = ?1 ORDER BY revision DESC LIMIT 1) AS rules`,
      )
      .bind(this.userId)
      .first<{ occurredAt: number | null; rules: string | null }>();
    return {
      earliestMonth: row?.occurredAt == null ? null : jakartaDate(row.occurredAt).slice(0, 7),
      rules: row?.rules ? spendingPolicy.parse(JSON.parse(row.rules)) : defaultPolicy,
    };
  }

  async withGrabTrips<T extends { counterparty: string; amountMinor: number; currency: string }>(
    transactions: T[],
  ): Promise<(T & { trip?: GrabTrip })[]> {
    const codes = [
      ...new Set(
        transactions.flatMap(({ counterparty }) => {
          const code = grabBookingCode(counterparty);
          return code === undefined ? [] : [code];
        }),
      ),
    ];
    const receipts = new Map<string, ParsedGrabReceipt[]>();
    if (codes.length > 0) {
      // One query keeps a long Payee history within D1's per-invocation query limit.
      const { results } = await this.db
        .prepare(
          'SELECT bookingCode, kind, amountMinor, currency, "from", "to" FROM grabReceipts WHERE userId = ? AND bookingCode IN (SELECT value FROM json_each(?))',
        )
        .bind(this.userId, JSON.stringify(codes))
        .all<ParsedGrabReceipt>();
      for (const receipt of results) {
        const matches = receipts.get(receipt.bookingCode) ?? [];
        matches.push(receipt);
        receipts.set(receipt.bookingCode, matches);
      }
    }
    return transactions.map((transaction) => {
      const code = grabBookingCode(transaction.counterparty);
      const trip = grabTrip(transaction, code === undefined ? [] : (receipts.get(code) ?? []));
      return trip === undefined ? transaction : { ...transaction, trip };
    });
  }

  private async recordContext(): Promise<RecordContext> {
    const [{ payees, hints }, history] = await Promise.all([
      this.categories(),
      this.historyContext(),
    ]);
    return { payees, hints, ...history };
  }

  private async repeatingEnds() {
    const { results } = await this.db
      .prepare("SELECT name, currency, lastPaidAt FROM repeatingPaymentEnds WHERE userId = ?")
      .bind(this.userId)
      .all<RepeatingEnd>();
    return new Map(
      results.map(({ name, currency, lastPaidAt }) => [
        JSON.stringify([name, currency]),
        lastPaidAt,
      ]),
    );
  }

  private async monthData(
    period: MonthPeriod,
    transactions: Transaction[],
    ends: Map<string, number>,
    { earliestMonth, rules }: RecordContext,
    categories: ReturnType<typeof resolveCategories>,
  ) {
    const data = monthOverview(transactions, period, categories, ends);
    return {
      ...data,
      rules,
      earliestMonth,
      transactions: await this.withGrabTrips(data.transactions),
    };
  }

  private monthRows({ month, throughDay }: MonthPeriod) {
    return this.transactions(monthStart(shiftMonth(month, -6)), monthEnd(month, throughDay));
  }

  private trendRows(today: string) {
    const month = today.slice(0, 7);
    return this.transactions(
      monthStart(shiftMonth(month, -11)),
      monthEnd(month, Number(today.slice(8))),
    );
  }

  async month(period: MonthPeriod) {
    const [rows, ends, context] = await Promise.all([
      this.monthRows(period),
      this.repeatingEnds(),
      this.recordContext(),
    ]);
    return this.monthData(
      period,
      rows,
      ends,
      context,
      resolveCategories(rows, context.payees, context.hints),
    );
  }

  async payeeMap() {
    return (await this.categories()).payees;
  }

  async exportReport(request: ReportRequest) {
    const today = request.today ?? jakartaDate(Date.now());
    const window = reportWindow(request, today);
    // Only the monthly report states a pace, so only it reads the six months before.
    const historyFrom =
      window.period === "monthly"
        ? monthStart(shiftMonth(window.from.slice(0, 7), -6))
        : window.fromMs;
    const [rows, context] = await Promise.all([
      this.transactions(historyFrom, window.beforeMs),
      this.recordContext(),
    ]);
    return buildPeriodReport(
      rows,
      resolveCategories(rows, context.payees, context.hints).effective,
      window,
      context.rules,
    );
  }

  async trends(today: string) {
    const [rows, { payees, hints, earliestMonth }] = await Promise.all([
      this.trendRows(today),
      this.recordContext(),
    ]);
    return summarizeTrends(
      rows,
      resolveCategories(rows, payees, hints).effective,
      today,
      earliestMonth,
    );
  }

  async dashboard(month: string, today: string) {
    const current = today.slice(0, 7);
    const throughDay = month === current ? Number(today.slice(8)) : undefined;
    const period = { month, throughDay };
    const history = this.trendRows(today);
    // Trends already contains the seven months required for recent Month views.
    // For distant views read the requested range without loading the intervening years.
    const start = monthStart(shiftMonth(month, -6));
    const end = monthEnd(month, throughDay);
    const covered = month <= current && start >= monthStart(shiftMonth(current, -11));
    const [preferences, context, ends, receipts, rows, selected] = await Promise.all([
      this.preferences(),
      this.recordContext(),
      this.repeatingEnds(),
      this.db
        .prepare(
          `SELECT MAX(receivedAt) AS latestEmailAt,
        COUNT(*) FILTER (WHERE failed) AS unreadReceipts,
        COUNT(*) FILTER (WHERE failed AND receivedAt >= ?2 AND receivedAt < ?3) AS failedToday
        FROM (SELECT e.receivedAt, json_extract(e.parse, '$.status') = 'failed'
          AND e.mailbox = c.emailAddress AND e.receivedAt >= c.consentFrom AS failed
          FROM inboundEmails e LEFT JOIN gmailConnections c ON c.userId = e.userId
          WHERE e.userId = ?1 ORDER BY e.receivedAt DESC LIMIT 50)`,
        )
        .bind(
          this.userId,
          Date.parse(today + "T00:00:00+07:00"),
          monthEnd(current, Number(today.slice(8))),
        )
        .first<{ latestEmailAt: number | null; unreadReceipts: number; failedToday: number }>(),
      history,
      covered ? undefined : this.monthRows(period),
    ]);
    const { payees, hints, earliestMonth } = context;
    const monthRows =
      selected ?? rows.filter(({ occurredAt }) => occurredAt >= start && occurredAt < end);
    const categories = resolveCategories(selected ? [...rows, ...selected] : rows, payees, hints);
    return {
      data: await this.monthData(period, monthRows, ends, context, categories),
      trends: summarizeTrends(rows, categories.effective, today, earliestMonth),
      latestEmailAt: receipts?.latestEmailAt ?? null,
      unreadReceipts: receipts?.unreadReceipts ?? 0,
      failedToday: receipts?.failedToday ?? 0,
      preferences,
    };
  }

  private async spendingRows(from: string, before: string) {
    const [rows, { payees, hints }] = await Promise.all([
      this.transactions(
        Date.parse(from + "T00:00:00+07:00"),
        Date.parse(before + "T00:00:00+07:00"),
      ),
      this.categories(),
    ]);
    const { effective } = resolveCategories(rows, payees, hints);
    return rows.map((row) => ({
      ...row,
      group: effective.get(payeeKey(row.counterparty)) ?? null,
    }));
  }

  async history(today: string) {
    const rows = await this.spendingRows(today.slice(0, 7) + "-01", shiftDate(today, 1));
    return this.withGrabTrips(
      rows
        .reverse()
        .map(
          ({
            _id,
            _creationTime,
            counterparty,
            occurredAt,
            amountMinor,
            currency,
            direction,
            group,
            incoming,
            bankTransfer,
          }) => ({
            _id,
            _creationTime,
            counterparty,
            occurredAt,
            amountMinor,
            currency,
            direction,
            group,
            incoming,
            bankTransfer,
          }),
        ),
    );
  }

  async spending(from: string, before: string) {
    return { from, before, ...spendingSummary(await this.spendingRows(from, before)) };
  }

  async compare(through: string, days: number) {
    const { previousFrom, before } = comparisonWindow(through, days);
    return compareSpending(await this.spendingRows(previousFrom, before), through, days);
  }

  async payee(name: string, today: string) {
    const [transactions, { payees, hints }] = await Promise.all([
      this.transactions(undefined, undefined, name),
      this.categories(),
    ]);
    const decision = payees.has(name) ? null : createGroupSuggester(payees, hints)(name);
    const summary = summarizePayee(transactions, payees.get(name) ?? null, today);
    return {
      ...summary,
      name,
      counterparty: summary.transactions[0]?.counterparty ?? name,
      suggestedGroup: decision?.group ?? null,
      ...(decision?.automatic ? { automaticGroup: decision.group } : {}),
      transactions: await this.withGrabTrips(summary.transactions),
    };
  }

  async recentEmails(): Promise<InboundEmail[]> {
    const { results } = await this.db
      .prepare(
        `SELECT ${emailFields} FROM inboundEmails WHERE userId = ? ORDER BY receivedAt DESC LIMIT 50`,
      )
      .bind(this.userId)
      .all<EmailRow>();
    return results.map(({ parse, ...email }) => ({ ...email, parse: parseStatus(parse) }));
  }

  async isParsed(gmailMessageId: string, mailbox: string): Promise<boolean> {
    const row = await this.db
      .prepare(
        "SELECT 1 AS complete FROM inboundEmails WHERE userId = ? AND mailbox = ? AND gmailMessageId = ? AND json_extract(parse, '$.status') IN ('parsed', 'grabReceipt')",
      )
      .bind(this.userId, mailbox, gmailMessageId)
      .first();
    return row !== null;
  }

  async setPayeeGroup({
    counterparty,
    group,
    onlyUnassigned,
  }: {
    counterparty: string;
    group: GroupId | null;
    onlyUnassigned?: boolean;
  }) {
    const name = payeeKey(counterparty);
    const changes = new GroupChanges(this.db, this.userId, this.track);
    const version = await changes.version();
    const current = await this.db
      .prepare('SELECT "group" FROM payees WHERE userId = ? AND name = ?')
      .bind(this.userId, name)
      .first<{ group: GroupId }>();
    if ((current?.group ?? null) === group) return null;
    if (onlyUnassigned && current)
      throw new HttpError(409, "This Payee has already been corrected.");
    const batch = await changes.prepare(version, [
      { payeeKey: name, from: current?.group ?? null, to: group },
    ]);
    await changes.apply(batch.id, undefined, "owner");
    return batch.id;
  }

  async endRepeatingPayment({
    counterparty,
    currency,
    lastPaidAt,
  }: {
    counterparty: string;
    currency: string;
    lastPaidAt: number;
  }) {
    await this.db
      .prepare(
        "INSERT INTO repeatingPaymentEnds (userId, name, currency, lastPaidAt) VALUES (?, ?, ?, ?) ON CONFLICT (userId, name, currency) DO UPDATE SET lastPaidAt = MAX(repeatingPaymentEnds.lastPaidAt, excluded.lastPaidAt)",
      )
      .bind(this.userId, payeeKey(counterparty), currency, lastPaidAt)
      .run();
  }

  async deleteTransaction(
    id: string,
    grant?: { consentId: string; clientId: string; generation: number },
  ) {
    // An MCP delete re-checks the live grant inside the batch, so an Owner who
    // lowers access mid-request stops it.
    const guard = grant
      ? "AND EXISTS (SELECT 1 FROM mcpGrants g WHERE g.userId = ? AND g.consentId = ? AND g.clientId = ? AND g.access = 'write' AND g.generation = ?)"
      : "";
    const guardArgs = grant ? [this.userId, grant.consentId, grant.clientId, grant.generation] : [];
    // The row stays, marked, so a later receipt with the same reference finds it and
    // adds nothing. The Inbound Email keeps its parsed status, so Gmail Sync skips it.
    const marked = await this.db
      .prepare(
        `UPDATE transactions SET deletedAt = ?, deletedBy = ?, deletedConsentId = ?
         WHERE userId = ? AND _id = ? AND deletedAt IS NULL ${guard} RETURNING _id`,
      )
      .bind(
        Date.now(),
        grant ? "mcp" : "owner",
        grant?.consentId ?? null,
        this.userId,
        id,
        ...guardArgs,
      )
      .run<{ _id: string }>();
    if (marked.results.length > 0) {
      this.track({ name: "payment_deleted", by: grant ? "ai" : "owner" });
      return { deleted: true as const, id };
    }
    const row = await this.db
      .prepare("SELECT deletedAt FROM transactions WHERE userId = ? AND _id = ?")
      .bind(this.userId, id)
      .first<{ deletedAt: number | null }>();
    if (row?.deletedAt != null) return { deleted: true as const, id };
    if (row) throw new HttpError(403, "AI access changed. Check Fud Settings and try again.");
    throw new HttpError(404, "Transaction not found. Refresh your record.");
  }

  async receive(
    email: EmailPayload,
    connectionId: string,
  ): Promise<{ inserted: boolean; newTransaction: boolean }> {
    const existing = await this.db
      .prepare(
        "SELECT e.parse FROM gmailConnections c LEFT JOIN inboundEmails e ON e.userId = c.userId AND e.mailbox = c.emailAddress AND e.gmailMessageId = ? WHERE c.userId = ? AND c.id = ?",
      )
      .bind(email.gmailMessageId, this.userId, connectionId)
      .first<{ parse: string | null }>();
    if (existing === null) return { inserted: false, newTransaction: false };
    const previous = existing.parse === null ? null : parseStatus(existing.parse).status;
    if (previous === "parsed" || previous === "grabReceipt")
      return { inserted: false, newTransaction: false };
    const { result: parsed, parserId } = parseAttempt(email);
    const general = generalSubject(email.subject);
    // A candidate from the broader search may be unrelated. Keep no record of a non-match.
    if (general && parsed.status !== "parsed") return { inserted: false, newTransaction: false };
    const emailId = crypto.randomUUID();
    const itemId = crypto.randomUUID();
    const now = Date.now();
    // Every write checks the connection generation, including retries of existing metadata.
    const live = "EXISTS (SELECT 1 FROM gmailConnections c WHERE c.userId = ? AND c.id = ?)";
    const pending = `userId = ? AND mailbox = (SELECT emailAddress FROM gmailConnections WHERE userId = ? AND id = ?) AND gmailMessageId = ? AND json_extract(parse, '$.status') IN ('failed', 'unrecognized') AND ${live}`;
    const pendingArgs = [
      this.userId,
      this.userId,
      connectionId,
      email.gmailMessageId,
      this.userId,
      connectionId,
    ];
    const statements = [
      this.db
        .prepare(
          `INSERT INTO inboundEmails (userId, _id, _creationTime, mailbox, gmailMessageId, "from", subject, receivedAt, parse) SELECT userId, ?, ?, emailAddress, ?, ?, ?, ?, '{"status":"unrecognized"}' FROM gmailConnections WHERE userId = ? AND id = ? ON CONFLICT (userId, mailbox, gmailMessageId) DO NOTHING RETURNING _id`,
        )
        .bind(
          emailId,
          now,
          email.gmailMessageId,
          email.from,
          general ? "Transaction receipt" : email.subject,
          email.receivedAt,
          this.userId,
          connectionId,
        ),
    ];
    if (parsed.status === "parsed") {
      const tx = parsed.transaction;
      statements.push(
        this.db
          .prepare(
            `INSERT INTO transactions (userId, _id, _creationTime, emailId, amountMinor, currency, direction, counterparty, payeeKey, occurredAt, parserId, reference, bankTransfer, receivedMoney) SELECT userId, ?, ?, _id, ?, ?, ?, ?, ?, ?, ?, ?, ?, ? FROM inboundEmails WHERE ${pending} ON CONFLICT (userId, reference) DO NOTHING RETURNING _id`,
          )
          .bind(
            itemId,
            now,
            tx.amountMinor,
            tx.currency,
            tx.direction,
            tx.counterparty,
            payeeKey(tx.counterparty),
            tx.occurredAt,
            parsed.parserId,
            tx.reference ?? null,
            Number(tx.bankTransfer === true),
            Number(tx.incoming === true),
            ...pendingArgs,
          ),
      );
      const lookup = tx.reference === undefined ? "_id = ?" : "reference = ?";
      statements.push(
        this.db
          .prepare(
            `UPDATE inboundEmails SET parse = json_object('status', 'parsed', 'transactionId', (SELECT _id FROM transactions WHERE userId = ? AND ${lookup})) WHERE ${pending}`,
          )
          .bind(this.userId, tx.reference ?? itemId, ...pendingArgs),
      );
    } else if (parsed.status === "grabReceipt") {
      const receipt = parsed.grabReceipt;
      statements.push(
        this.db
          .prepare(
            `INSERT INTO grabReceipts (userId, _id, emailId, bookingCode, kind, amountMinor, currency, "from", "to") SELECT userId, ?, _id, ?, ?, ?, ?, ?, ? FROM inboundEmails WHERE ${pending} ON CONFLICT (userId, emailId) DO NOTHING RETURNING _id`,
          )
          .bind(
            itemId,
            receipt.bookingCode,
            receipt.kind,
            receipt.amountMinor,
            receipt.currency,
            receipt.from,
            receipt.to,
            ...pendingArgs,
          ),
      );
      statements.push(
        this.db
          .prepare(
            `UPDATE inboundEmails SET parse = json_object('status', 'grabReceipt', 'grabReceiptId', (SELECT _id FROM grabReceipts WHERE userId = ? AND emailId = inboundEmails._id)) WHERE ${pending}`,
          )
          .bind(this.userId, ...pendingArgs),
      );
    } else {
      const status: ParseStatus =
        parsed.status === "failed"
          ? { status: "failed", reason: "Receipt could not be parsed." }
          : parsed;
      statements.push(
        this.db
          .prepare(`UPDATE inboundEmails SET parse = ? WHERE ${pending}`)
          .bind(JSON.stringify(status), ...pendingArgs),
      );
    }
    const results = await this.db.batch<{ _id: string }>(statements);
    // A retry that fails the same way is not news.
    if (parsed.status === "failed" && previous !== "failed" && parserId)
      reportParseFailure(parserId, parsed.reason);
    return {
      inserted: results[0].results.length > 0,
      newTransaction: parsed.status === "parsed" && results[1].results.length > 0,
    };
  }

  async subscribe({ endpoint, p256dh, auth }: PushSubscription) {
    // A browser endpoint belongs to one Owner, even when the browser changes accounts.
    await this.db.batch([
      this.db
        .prepare("DELETE FROM pushSubscriptions WHERE endpoint = ? AND userId <> ?")
        .bind(endpoint, this.userId),
      this.db
        .prepare(
          "INSERT INTO pushSubscriptions (userId, endpoint, p256dh, auth) VALUES (?, ?, ?, ?) ON CONFLICT (userId, endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth",
        )
        .bind(this.userId, endpoint, p256dh, auth),
    ]);
  }

  async unsubscribe(endpoint: string): Promise<boolean> {
    const removed = await this.db
      .prepare("DELETE FROM pushSubscriptions WHERE userId = ? AND endpoint = ?")
      .bind(this.userId, endpoint)
      .run();
    return removed.meta.changes > 0;
  }
}
