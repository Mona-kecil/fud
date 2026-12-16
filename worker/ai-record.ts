import type { D1Database } from "@cloudflare/workers-types";
import { z } from "zod";
import { groupId } from "../domain/ai";
import { createGroupSuggester, resolveCategories } from "../domain/groupSuggestion";
import { groups, type GroupId } from "../domain/groups";
import { payeeKey } from "../domain/payee";
import { countsInSpent, isMonth, jakartaDate, validateToday } from "../domain/spendingRules";
import { GroupChanges } from "./group-changes";
import { HttpError } from "./errors";
import { Ledger } from "./ledger";

const allowed = groups.filter(({ id }) => id !== "own").map(({ id, label }) => ({ id, label }));
const page = {
  limit: z.number().int().min(1).max(100).default(50),
  cursor: z.string().max(2048).optional(),
};
const date = z.string().refine((value) => {
  try {
    validateToday(value);
    return true;
  } catch {
    return false;
  }
}, "Use YYYY-MM-DD.");
const validRange = ({ from, before }: { from: string; before: string }) =>
  before > from && Date.parse(before) - Date.parse(from) <= 366 * 86_400_000;
const rangeError = "Choose a range of 1–366 days; before is exclusive.";
export const spendingQuery = z
  .strictObject({ from: date, before: date })
  .refine(validRange, rangeError);
export const comparisonQuery = z.strictObject({
  days: z.number().int().min(1).max(31),
  through: date.optional(),
});
export const transactionQuery = z
  .strictObject({
    from: date,
    before: date,
    payeeKey: z.string().min(1).max(200).optional(),
    groupId: groupId.nullable().optional(),
    currency: z
      .string()
      .regex(/^[A-Z]{3}$/)
      .optional(),
    ...page,
  })
  .refine(validRange, rangeError);
export const categoryQuery = z.strictObject(page);
export const payeeQuery = z.strictObject({ groupId: groupId.nullable().optional(), ...page });
export const monthQuery = z.strictObject({ month: z.string().refine(isMonth, "Use YYYY-MM.") });
const cursorSchema = z.object({
  filter: z.string(),
  version: z.number().int(),
  at: z.number(),
  key: z.string(),
});
const encodeCursor = (value: z.infer<typeof cursorSchema>) =>
  btoa(String.fromCharCode(...new TextEncoder().encode(JSON.stringify(value))));

export class AiRecord {
  private readonly ledger: Ledger;
  private readonly changes: GroupChanges;
  constructor(
    private readonly db: D1Database,
    private readonly userId: string,
  ) {
    this.ledger = new Ledger(db, userId);
    this.changes = new GroupChanges(db, userId);
  }

  private async pagination(filters: object, cursor?: string) {
    const filter = Array.from(
      new Uint8Array(
        await crypto.subtle.digest(
          "SHA-256",
          new TextEncoder().encode(JSON.stringify([this.userId, filters])),
        ),
      ),
      (byte) => byte.toString(16).padStart(2, "0"),
    ).join("");
    const version = await this.changes.version();
    if (!cursor) return { filter, version, at: Number.MAX_SAFE_INTEGER, key: "" };
    try {
      const parsed = cursorSchema.parse(
        JSON.parse(
          new TextDecoder("utf-8", { fatal: true }).decode(
            Uint8Array.from(atob(cursor), (char) => char.charCodeAt(0)),
          ),
        ),
      );
      if (parsed.filter !== filter || parsed.version !== version) throw new Error();
      return parsed;
    } catch {
      throw new HttpError(
        400,
        "This cursor expired or belongs to another query. Start the list again.",
      );
    }
  }

  async transactions(input: z.infer<typeof transactionQuery>) {
    const { limit, cursor, ...filters } = input;
    const state = await this.pagination(filters, cursor);
    const [{ payees: assignments, hints }, rows] = await Promise.all([
      this.ledger.categories(),
      this.db
        .prepare(
          `SELECT t._id AS id, t.payeeKey, t.counterparty, t.amountMinor, t.currency, t.direction, t.incoming, t.occurredAt, p."group" AS groupId
        FROM liveTransactions t LEFT JOIN payees p ON p.userId = t.userId AND p.name = t.payeeKey
        WHERE t.userId = ? AND t.occurredAt >= ? AND t.occurredAt < ?
        AND (? IS NULL OR t.payeeKey = ?) AND (? = 0 OR p."group" IS ?)
        AND (? IS NULL OR t.currency = ?) AND (t.occurredAt < ? OR (t.occurredAt = ? AND t._id < ?))
        ORDER BY t.occurredAt DESC, t._id DESC LIMIT ?`,
        )
        .bind(
          this.userId,
          Date.parse(`${input.from}T00:00:00+07:00`),
          Date.parse(`${input.before}T00:00:00+07:00`),
          input.payeeKey === undefined ? null : payeeKey(input.payeeKey),
          input.payeeKey === undefined ? null : payeeKey(input.payeeKey),
          input.groupId === undefined ? 0 : 1,
          input.groupId ?? null,
          input.currency ?? null,
          input.currency ?? null,
          state.at,
          state.at,
          state.key,
          limit + 1,
        )
        .all<{
          id: string;
          payeeKey: string;
          counterparty: string;
          amountMinor: number;
          currency: string;
          direction: "debit" | "credit";
          incoming: number;
          occurredAt: number;
          groupId: GroupId | null;
        }>(),
    ]);
    const items = rows.results.slice(0, limit);
    const last = items.at(-1);
    const { effective } = resolveCategories(items, assignments, hints);
    return {
      timeZone: "Asia/Jakarta",
      amountUnit: "hundredths",
      groupVersion: state.version,
      items: items.map((row) => {
        const effectiveGroupId = row.groupId ?? effective.get(row.payeeKey) ?? null;
        const transaction = { ...row, incoming: row.incoming === 1, group: effectiveGroupId };
        return {
          ...row,
          incoming: transaction.incoming,
          effectiveGroupId,
          occurredAt: new Date(row.occurredAt).toISOString(),
          localDate: jakartaDate(row.occurredAt),
          countsInSpent: countsInSpent(transaction),
        };
      }),
      nextCursor:
        rows.results.length > limit && last
          ? encodeCursor({ ...state, at: last.occurredAt, key: last.id })
          : null,
    };
  }

  async payees(input: z.infer<typeof payeeQuery>) {
    const { limit, cursor, ...filters } = input;
    const state = await this.pagination(filters, cursor);
    const [{ payees: assignments, hints }, rows] = await Promise.all([
      this.ledger.categories(),
      this.db
        .prepare(
          `SELECT t.payeeKey, p."group" AS groupId, COUNT(*) AS transactions,
        MIN(t.occurredAt) AS firstAt, MAX(t.occurredAt) AS latestAt, MAX(t.bankTransfer) AS bankTransfer, MAX(t.incoming) AS hasIncoming,
        SUM(CASE WHEN t.currency = 'IDR' AND t.incoming=0 AND (p."group" IS NULL OR p."group" != 'own') THEN CASE WHEN t.direction = 'debit' THEN t.amountMinor ELSE -t.amountMinor END ELSE 0 END) AS spentMinor
        FROM liveTransactions t LEFT JOIN payees p ON p.userId = t.userId AND p.name = t.payeeKey
        WHERE t.userId = ? AND t.payeeKey > ? AND (? = 0 OR p."group" IS ?)
        GROUP BY t.payeeKey ORDER BY t.payeeKey LIMIT ?`,
        )
        .bind(
          this.userId,
          state.key,
          input.groupId === undefined ? 0 : 1,
          input.groupId ?? null,
          limit + 1,
        )
        .all<{
          payeeKey: string;
          groupId: GroupId | null;
          transactions: number;
          firstAt: number;
          latestAt: number;
          bankTransfer: number;
          hasIncoming: number;
          spentMinor: number;
        }>(),
    ]);
    const suggest = createGroupSuggester(assignments, hints);
    const items = rows.results.slice(0, limit).map((row) => {
      const decision = suggest(row.payeeKey);
      return {
        ...row,
        bankTransfer: row.bankTransfer === 1,
        hasIncoming: row.hasIncoming === 1,
        suggestedGroupId: decision?.group ?? null,
        effectiveGroupId: row.groupId ?? (decision?.automatic ? decision.group : null),
      };
    });
    return {
      groupVersion: state.version,
      currency: "IDR",
      amountUnit: "hundredths",
      scope: "all_history_and_future",
      items,
      nextCursor:
        rows.results.length > limit && items.length
          ? encodeCursor({ ...state, key: items[items.length - 1].payeeKey })
          : null,
    };
  }

  async unresolved(input: z.infer<typeof categoryQuery>) {
    const page = await this.payees({ ...input, groupId: null });
    return {
      groupVersion: page.groupVersion,
      allowed,
      items: page.items
        .filter((item) => item.effectiveGroupId === null && !item.bankTransfer && !item.hasIncoming)
        .map(({ payeeKey, suggestedGroupId }) => ({
          payeeKey,
          hint: allowed.find(({ id }) => id === suggestedGroupId)?.id ?? null,
        })),
      nextCursor: page.nextCursor,
    };
  }

  async groups() {
    return {
      groupVersion: await this.changes.version(),
      groups: groups.map((group) => ({
        ...group,
        countsInSpent: group.id !== "own",
        writableByAi: group.id !== "own",
      })),
    };
  }

  async spending({ from, before }: z.infer<typeof spendingQuery>) {
    const today = jakartaDate(Date.now());
    if (Date.parse(before) > Date.parse(today) + 86_400_000)
      throw new HttpError(400, "Choose a range ending no later than today.");
    return this.ledger.spending(from, before);
  }

  async compare({ through, days }: z.infer<typeof comparisonQuery>) {
    const today = jakartaDate(Date.now());
    if (through && (through > today || through < "0001-01-01"))
      throw new HttpError(400, "Choose a date no later than today.");
    return this.ledger.compare(through ?? today, days);
  }

  async month(month: string) {
    const today = jakartaDate(Date.now());
    if (month > today.slice(0, 7))
      throw new HttpError(400, "Choose the current month or a past month.");
    const data = await this.ledger.month({
      month,
      ...(month === today.slice(0, 7) ? { throughDay: Number(today.slice(8, 10)) } : {}),
    });
    return {
      month,
      today,
      currency: "IDR",
      amountUnit: "hundredths",
      timeZone: "Asia/Jakarta",
      spentMinor: data.spentMinor,
      usualSpentMinor: data.usualSpentMinor,
      rules: data.rules,
      groups: data.groups,
      against: data.against,
      ungroupedPayees: data.ungroupedPayees,
      repeatingCount: data.repeating.length,
      repeating: data.repeating
        .slice(0, 50)
        .map(({ name, group, amountMinor, currency, lastPaidAt, nextDate }) => ({
          payeeKey: name,
          groupId: group,
          amountMinor,
          currency,
          lastPaidAt,
          nextDate,
        })),
    };
  }

  async trends() {
    return this.ledger.trends(jakartaDate(Date.now()));
  }
}
