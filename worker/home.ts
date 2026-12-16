import { categorySql, categoryBook, type CategoryRow } from "./category-book";
import type { D1Database } from "@cloudflare/workers-types";
import type { GroupId } from "../domain/groups";
import { resolveCategories, type CategoryHints } from "../domain/groupSuggestion";
import type { Transaction } from "../domain/model";
import { payeeKey } from "../domain/payee";
import { defaultPolicy, spendingPolicy, type SpendingPolicy } from "../domain/spendingPolicy";
import {
  monthEnd,
  monthStart,
  needsTransferCheck,
  shiftMonth,
  spendingThroughToday,
  validateToday,
} from "../domain/spendingRules";

const DAY_LIMITS = [6, 3, 3] as const;
const TRANSFER_BATCH_LIMIT = 60;

const transactionColumns =
  "_id, _creationTime, emailId, amountMinor, currency, direction, counterparty, occurredAt, parserId, reference, bankTransfer, incoming";
const aliasedTransactionColumns =
  "t._id, t._creationTime, t.emailId, t.amountMinor, t.currency, t.direction, t.counterparty, t.occurredAt, t.parserId, t.reference, t.bankTransfer, t.incoming";

type TransactionRow = Omit<Transaction, "reference" | "bankTransfer" | "incoming"> & {
  reference: string | null;
  bankTransfer: number;
  incoming: number;
};

type HomeMetaRow = {
  revision: number;
  onboarded: number;
  rules: string | null;
};

type ReceiptSummaryRow = {
  failedToday: number;
};

type DailyProjectionRow = {
  date: string;
  spentMinor: number;
  txCount: number;
  nonIncomingCount: number;
};

type RevisionRow = { revision: number };

type HomeDay = {
  date: string;
  spentMinor: number;
  count: number;
};

type HomeTransaction = Transaction & {
  group: GroupId | null;
};

export type HomeData = {
  revision: string;
  today: string;
  spentMinor: number;
  usualSpentMinor: number | null;
  rules: SpendingPolicy;
  days: HomeDay[];
  transactions: HomeTransaction[];
  transfer: HomeTransaction | null;
  failedToday: number;
  onboarded: boolean;
};

function dayStart(date: string): number {
  return Date.parse(`${date}T00:00:00+07:00`);
}

function mapTransaction({
  reference,
  bankTransfer,
  incoming,
  ...transaction
}: TransactionRow): Transaction {
  return {
    ...transaction,
    ...(reference === null ? {} : { reference }),
    ...(incoming === 1 ? { incoming: true } : {}),
    ...(bankTransfer === 1 ? { bankTransfer: true } : {}),
  };
}

function attachGroup(
  transactions: readonly Transaction[],
  effective: ReadonlyMap<string, GroupId>,
): HomeTransaction[] {
  return transactions.map((transaction) => ({
    ...transaction,
    group: effective.get(payeeKey(transaction.counterparty)) ?? null,
  }));
}

type Query = [string, ...(number | string)[]];

// Each branch seeks to one day. A window function over the whole month would
// read every payment before applying the per-day limit.
const visibleSql = DAY_LIMITS.map((limit, offset) => {
  const midnight = `(SELECT unixepoch(date || 'T00:00:00+07:00')*1000 FROM ownerDailySpending
    WHERE userId=?1 AND date BETWEEN ?2 AND ?3 ORDER BY date DESC LIMIT 1 OFFSET ${offset})`;
  return `SELECT * FROM (SELECT ${transactionColumns} FROM liveTransactions
    WHERE userId=?1 AND occurredAt>=${midnight} AND occurredAt<${midnight}+86400000
    ORDER BY occurredAt DESC,_id DESC LIMIT ${limit})`;
}).join(" UNION ALL ");

const policySql =
  "SELECT rules FROM ownerSpendingRules WHERE userId=?1 ORDER BY revision DESC LIMIT 1";

export function homeQueries(userId: string, today: string): Query[] {
  validateToday(today);
  const month = today.slice(0, 7);
  const cutoff = monthEnd(month, Number(today.slice(8)));
  return [
    [
      `SELECT COALESCE((SELECT revision FROM ownerHomeState WHERE userId=?1),0) AS revision,
        EXISTS(SELECT 1 FROM ownerPreferences WHERE userId=?1) AS onboarded,
        (${policySql}) AS rules`,
      userId,
    ],
    [
      `SELECT COUNT(*) AS failedToday FROM (
       SELECT e.receivedAt,json_extract(e.parse,'$.status')='failed'
         AND e.mailbox=c.emailAddress AND e.receivedAt>=c.consentFrom AS failed
       FROM inboundEmails e LEFT JOIN gmailConnections c ON c.userId=e.userId
       WHERE e.userId=?1 AND e.receivedAt>=?2 ORDER BY e.receivedAt DESC LIMIT 50
     ) WHERE failed AND receivedAt<?3`,
      userId,
      dayStart(today),
      cutoff,
    ],
    [
      `SELECT date,spentMinor,txCount,nonIncomingCount FROM ownerDailySpending
       WHERE userId=?1 AND date BETWEEN ?2 AND ?3 ORDER BY date DESC`,
      userId,
      shiftMonth(month, -6) + "-01",
      today,
    ],
    [visibleSql, userId, month + "-01", today],
    [
      `SELECT ${aliasedTransactionColumns} FROM liveTransactions t
       LEFT JOIN payees p ON p.userId=t.userId AND p.name=t.payeeKey
       WHERE t.userId=?1 AND t.occurredAt>=?2 AND t.occurredAt<?3
         AND t.bankTransfer=1 AND t.currency='IDR' AND t.direction='debit'
         AND t.amountMinor>=COALESCE(json_extract((${policySql}),'$.alertIdr'),?4)*100
         AND p.name IS NULL ORDER BY t.occurredAt DESC,t._id DESC LIMIT ?5`,
      userId,
      monthStart(month),
      cutoff,
      defaultPolicy.alertIdr,
      TRANSFER_BATCH_LIMIT,
    ],
    [
      `SELECT * FROM (${categorySql}) WHERE EXISTS(
        SELECT 1 FROM ownerDailySpending WHERE userId=?1 AND date BETWEEN ?2 AND ?3)`,
      userId,
      month + "-01",
      today,
    ],
  ];
}

function firstTransferMatch(
  candidates: readonly Transaction[],
  payees: ReadonlyMap<string, GroupId>,
  rules: SpendingPolicy,
  hints: CategoryHints,
): HomeTransaction | null {
  if (candidates.length === 0) return null;
  const { effective } = resolveCategories(candidates, payees, hints);
  for (const candidate of candidates) {
    const grouped: HomeTransaction = {
      ...candidate,
      group: effective.get(payeeKey(candidate.counterparty)) ?? null,
    };
    if (needsTransferCheck(grouped, rules)) return grouped;
  }
  return null;
}

export async function readRevision(db: D1Database, userId: string): Promise<string> {
  const row = await db
    .prepare("SELECT revision FROM ownerHomeState WHERE userId = ?")
    .bind(userId)
    .first<RevisionRow>();
  return String(row?.revision ?? 0);
}

export async function readHome(db: D1Database, userId: string, today: string): Promise<HomeData> {
  const monthStartDate = today.slice(0, 7) + "-01";
  // D1 batches execute in one transaction. A concurrent import cannot split
  // the totals, visible payments and revision across different snapshots.
  const [metaResult, receiptsResult, dailyResult, visibleResult, transferResult, payeesResult] =
    await db.batch<
      HomeMetaRow | ReceiptSummaryRow | DailyProjectionRow | TransactionRow | CategoryRow
    >(homeQueries(userId, today).map(([sql, ...params]) => db.prepare(sql).bind(...params)));
  const meta = metaResult.results[0] as HomeMetaRow | undefined;
  const receipts = receiptsResult.results[0] as ReceiptSummaryRow | undefined;
  const dailyRows = dailyResult.results as DailyProjectionRow[];

  const revision = String(meta?.revision ?? 0);
  const onboarded = meta?.onboarded === 1;
  const rules = meta?.rules ? spendingPolicy.parse(JSON.parse(meta.rules)) : defaultPolicy;
  const failedToday = receipts?.failedToday ?? 0;

  const days = dailyRows
    .filter((row) => row.date >= monthStartDate && row.txCount > 0)
    .slice(0, DAY_LIMITS.length)
    .map(({ date, spentMinor, txCount }) => ({ date, spentMinor, count: txCount }));
  const { spentMinor, usualSpentMinor } = spendingThroughToday(dailyRows, today);

  const { payees, hints } = categoryBook(payeesResult.results as CategoryRow[]);
  const visible = (visibleResult.results as TransactionRow[]).map(mapTransaction);
  const visibleCategories = resolveCategories(visible, payees, hints);
  const transactions = attachGroup(visible, visibleCategories.effective);

  // Keep the prompt bounded even when every candidate auto-categorizes.
  const transferRows = (transferResult.results as TransactionRow[]).map(mapTransaction);
  const transfer = firstTransferMatch(transferRows, payees, rules, hints);

  return {
    revision,
    today,
    spentMinor,
    usualSpentMinor,
    rules,
    days,
    transactions,
    transfer,
    failedToday,
    onboarded,
  };
}

export async function reconcileHome(
  db: D1Database,
  userId: string,
): Promise<{ revision: string; days: number }> {
  const results = await db.batch<{ revision?: number; days?: number }>([
    db.prepare("DELETE FROM ownerDailySpending WHERE userId = ?").bind(userId),
    db
      .prepare(
        `INSERT INTO ownerDailySpending (userId, date, spentMinor, txCount, nonIncomingCount)
         SELECT
           t.userId,
           date(CAST((t.occurredAt + 25200000) / 1000 AS INTEGER), 'unixepoch') AS date,
           SUM(
             CASE
               WHEN t.currency = 'IDR' AND t.incoming = 0 AND COALESCE(p."group", '') <> 'own'
               THEN CASE WHEN t.direction = 'debit' THEN t.amountMinor ELSE -t.amountMinor END
               ELSE 0
             END
           ) AS spentMinor,
           COUNT(*) AS txCount,
           SUM(CASE WHEN t.incoming = 0 THEN 1 ELSE 0 END) AS nonIncomingCount
         FROM liveTransactions t
         LEFT JOIN payees p ON p.userId = t.userId AND p.name = t.payeeKey
         WHERE t.userId = ?
         GROUP BY t.userId, date`,
      )
      .bind(userId),
    db
      .prepare(
        `INSERT INTO ownerHomeState (userId, revision) VALUES (?, 1)
         ON CONFLICT (userId) DO UPDATE SET revision = revision + 1
         RETURNING revision`,
      )
      .bind(userId),
    db.prepare("SELECT COUNT(*) AS days FROM ownerDailySpending WHERE userId = ?").bind(userId),
  ]);
  return {
    revision: String(results[2].results[0]?.revision ?? 1),
    days: results[3].results[0]?.days ?? 0,
  };
}
