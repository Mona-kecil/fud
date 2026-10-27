import type { D1Database } from "@cloudflare/workers-types";
import { evaluateAlert } from "../domain/alertRules";
import type { EmailPayload } from "../domain/emailPayload";
import { grabBookingCode, grabTrip, type GrabTrip } from "../domain/grab";
import { suggestGroup } from "../domain/groupSuggestion";
import type { GroupId } from "../domain/groups";
import type { InboundEmail, ParseStatus, Transaction } from "../domain/model";
import { parseEmail, type ParsedGrabReceipt } from "../domain/parsers";
import { payeeKey } from "../domain/payee";
import { GroupChanges } from "./group-changes";
import {
  defaultPreferences,
  readPreferencesInput,
  type OwnerPreferences,
  type PreferencesInput,
} from "../domain/preferences";
import {
  groupsAgainstUsual,
  jakartaDate,
  monthEnd,
  monthStart,
  repeatingPayments,
  shiftMonth,
  summarizeMonth,
  summarizePayee,
  summarizeTrends,
} from "../domain/spendingRules";

type TransactionRow = Omit<Transaction, "reference"> & { reference: string | null };
type EmailRow = Omit<InboundEmail, "parse"> & { parse: string };
type PayeeRow = { name: string; group: GroupId };
type RepeatingEnd = { name: string; currency: string; lastPaidAt: number };
export type PushSubscription = { endpoint: string; p256dh: string; auth: string };

const transactionFields =
  "_id, _creationTime, emailId, amountMinor, currency, direction, counterparty, occurredAt, parserId, reference";
const emailFields = '_id, _creationTime, gmailMessageId, "from", subject, receivedAt, parse';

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
  ) {}

  async alert(now: number) {
    const month = jakartaDate(now).slice(0, 7);
    const [transactions, payees, preferences] = await Promise.all([
      this.transactions(monthStart(shiftMonth(month, -6)), monthEnd(month)),
      this.payees(),
      this.preferences(),
    ]);
    return evaluateAlert(transactions, payees, now, preferences.bigThresholdMinor);
  }

  async preferences(): Promise<OwnerPreferences> {
    const row = await this.db
      .prepare("SELECT bigThresholdMinor, groups FROM ownerPreferences WHERE userId = ?")
      .bind(this.userId)
      .first<{ bigThresholdMinor: number; groups: string }>();
    if (row === null) return { ...defaultPreferences, groups: [...defaultPreferences.groups] };
    const groups: unknown = JSON.parse(row.groups);
    const input = readPreferencesInput({ bigThresholdMinor: row.bigThresholdMinor, groups });
    if (input === null) throw new Error("Invalid stored preferences.");
    return { ...input, onboarded: true };
  }

  async savePreferences(input: PreferencesInput): Promise<OwnerPreferences> {
    await this.db
      .prepare(
        "INSERT INTO ownerPreferences (userId, bigThresholdMinor, groups) VALUES (?, ?, ?) ON CONFLICT (userId) DO UPDATE SET bigThresholdMinor = excluded.bigThresholdMinor, groups = excluded.groups",
      )
      .bind(this.userId, input.bigThresholdMinor, JSON.stringify(input.groups))
      .run();
    return { ...input, onboarded: true };
  }

  private async transactions(from?: number, through?: number, name?: string) {
    const statement =
      name !== undefined
        ? this.db
            .prepare(
              `SELECT ${transactionFields} FROM transactions WHERE userId = ? AND payeeKey = ? ORDER BY occurredAt DESC`,
            )
            .bind(this.userId, name)
        : this.db
            .prepare(
              `SELECT ${transactionFields} FROM transactions WHERE userId = ? AND occurredAt >= ? AND occurredAt < ? ORDER BY occurredAt`,
            )
            .bind(this.userId, from ?? 0, through ?? 8.64e15);
    const { results } = await statement.all<TransactionRow>();
    return results.map(({ reference, ...transaction }): Transaction =>
      reference === null ? transaction : { ...transaction, reference },
    );
  }

  private async payees() {
    const { results } = await this.db
      .prepare('SELECT name, "group" FROM payees WHERE userId = ?')
      .bind(this.userId)
      .all<PayeeRow>();
    return new Map(results.map(({ name, group }) => [name, group]));
  }

  private async earliestMonth() {
    const row = await this.db
      .prepare("SELECT occurredAt FROM transactions WHERE userId = ? ORDER BY occurredAt LIMIT 1")
      .bind(this.userId)
      .first<{ occurredAt: number }>();
    return row === null ? null : jakartaDate(row.occurredAt).slice(0, 7);
  }

  private async withGrabTrips<
    T extends { counterparty: string; amountMinor: number; currency: string },
  >(transactions: T[]): Promise<(T & { trip?: GrabTrip })[]> {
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

  async month({ month, throughDay }: { month: string; throughDay?: number }) {
    const [transactions, payees, ends, earliestMonth, preferences] = await Promise.all([
      this.transactions(monthStart(shiftMonth(month, -6)), monthEnd(month)),
      this.payees(),
      this.db
        .prepare("SELECT name, currency, lastPaidAt FROM repeatingPaymentEnds WHERE userId = ?")
        .bind(this.userId)
        .all<RepeatingEnd>(),
      this.earliestMonth(),
      this.preferences(),
    ]);
    const summary = summarizeMonth(
      transactions,
      payees,
      month,
      throughDay,
      preferences.bigThresholdMinor,
    );
    const ungrouped = new Set(
      summary.transactions
        .filter(({ group }) => group === null)
        .map(({ counterparty }) => payeeKey(counterparty)),
    );
    return {
      ...summary,
      against: groupsAgainstUsual(transactions, payees, month, throughDay),
      transactions: await this.withGrabTrips(summary.transactions),
      suggestions: [...ungrouped].flatMap((name) => {
        const group = suggestGroup(name, payees);
        return group === null ? [] : [{ name, group }];
      }),
      repeating: repeatingPayments(
        transactions,
        payees,
        monthEnd(month, throughDay),
        new Map(
          ends.results.map(({ name, currency, lastPaidAt }) => [
            JSON.stringify([name, currency]),
            lastPaidAt,
          ]),
        ),
      ),
      earliestMonth,
    };
  }

  async trends(today: string) {
    const month = today.slice(0, 7);
    const [transactions, payees, earliestMonth, preferences] = await Promise.all([
      this.transactions(
        monthStart(shiftMonth(month, -11)),
        monthEnd(month, Number(today.slice(8, 10))),
      ),
      this.payees(),
      this.earliestMonth(),
      this.preferences(),
    ]);
    return summarizeTrends(
      transactions,
      payees,
      today,
      earliestMonth,
      preferences.bigThresholdMinor,
    );
  }

  async payee(name: string, today: string) {
    const [transactions, payees, preferences] = await Promise.all([
      this.transactions(undefined, undefined, name),
      this.payees(),
      this.preferences(),
    ]);
    const summary = summarizePayee(
      transactions,
      payees.get(name) ?? null,
      today,
      preferences.bigThresholdMinor,
    );
    return {
      ...summary,
      name,
      counterparty: summary.transactions[0]?.counterparty ?? name,
      suggestedGroup: suggestGroup(name, payees),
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

  async latestReceivedAt() {
    const row = await this.db
      .prepare(
        "SELECT receivedAt FROM inboundEmails WHERE userId = ? ORDER BY receivedAt DESC LIMIT 1",
      )
      .bind(this.userId)
      .first<{ receivedAt: number }>();
    return row?.receivedAt ?? null;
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

  async setPayeeGroup({ counterparty, group }: { counterparty: string; group: GroupId | null }) {
    const name = payeeKey(counterparty);
    const changes = new GroupChanges(this.db, this.userId);
    const version = await changes.version();
    const current = await this.db
      .prepare('SELECT "group" FROM payees WHERE userId = ? AND name = ?')
      .bind(this.userId, name)
      .first<{ group: GroupId }>();
    if ((current?.group ?? null) === group) return;
    const batch = await changes.prepare(version, [
      { payeeKey: name, from: current?.group ?? null, to: group },
    ]);
    await changes.apply(batch.id);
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
    if (existing.parse !== null) {
      const { status } = parseStatus(existing.parse);
      if (status === "parsed" || status === "grabReceipt")
        return { inserted: false, newTransaction: false };
    }
    const parsed = parseEmail(email);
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
          email.subject,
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
            `INSERT INTO transactions (userId, _id, _creationTime, emailId, amountMinor, currency, direction, counterparty, payeeKey, occurredAt, parserId, reference) SELECT userId, ?, ?, _id, ?, ?, ?, ?, ?, ?, ?, ? FROM inboundEmails WHERE ${pending} ON CONFLICT (userId, reference) DO NOTHING RETURNING _id`,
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

  async unsubscribe(endpoint: string) {
    await this.db
      .prepare("DELETE FROM pushSubscriptions WHERE userId = ? AND endpoint = ?")
      .bind(this.userId, endpoint)
      .run();
  }
}

export type MonthData = Awaited<ReturnType<Ledger["month"]>>;
export type TrendsData = Awaited<ReturnType<Ledger["trends"]>>;
export type PayeeData = Awaited<ReturnType<Ledger["payee"]>>;
