import type { D1Database } from "@cloudflare/workers-types";
import { z } from "zod";
import { groupId } from "../domain/ai";
import { suggestGroup } from "../domain/groupSuggestion";
import { groups, type GroupId } from "../domain/groups";
import { payeeKey } from "../domain/payee";
import { isMonth, jakartaDate, validateToday } from "../domain/spendingRules";
import { GroupChanges } from "./group-changes";
import { HttpError } from "./errors";
import { Ledger } from "./ledger";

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
  .refine(
    ({ from, before }) =>
      before > from && Date.parse(before) - Date.parse(from) <= 366 * 86_400_000,
    "Choose a range of 1–366 days; before is exclusive.",
  );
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
    const [preferences, rows] = await Promise.all([
      this.ledger.preferences(),
      this.db
        .prepare(
          `SELECT t._id AS id, t.payeeKey, t.counterparty, t.amountMinor, t.currency, t.direction, t.occurredAt, p."group" AS groupId
        FROM transactions t LEFT JOIN payees p ON p.userId = t.userId AND p.name = t.payeeKey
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
          occurredAt: number;
          groupId: GroupId | null;
        }>(),
    ]);
    const items = rows.results.slice(0, limit);
    const last = items.at(-1);
    return {
      timeZone: "Asia/Jakarta",
      amountUnit: "hundredths",
      groupVersion: state.version,
      items: items.map((row) => ({
        ...row,
        occurredAt: new Date(row.occurredAt).toISOString(),
        localDate: jakartaDate(row.occurredAt),
        countsInSpent: row.currency === "IDR" && row.groupId !== "own",
        big:
          row.currency === "IDR" &&
          row.groupId !== "own" &&
          row.amountMinor >= preferences.bigThresholdMinor,
      })),
      nextCursor:
        rows.results.length > limit && last
          ? encodeCursor({ ...state, at: last.occurredAt, key: last.id })
          : null,
    };
  }

  async payees(input: z.infer<typeof payeeQuery>) {
    const { limit, cursor, ...filters } = input;
    const state = await this.pagination(filters, cursor);
    const [assignments, rows] = await Promise.all([
      this.db
        .prepare('SELECT name, "group" FROM payees WHERE userId = ?')
        .bind(this.userId)
        .all<{ name: string; group: GroupId }>(),
      this.db
        .prepare(
          `SELECT t.payeeKey, p."group" AS groupId, COUNT(*) AS transactions,
        MIN(t.occurredAt) AS firstAt, MAX(t.occurredAt) AS latestAt,
        SUM(CASE WHEN t.currency = 'IDR' AND (p."group" IS NULL OR p."group" != 'own') THEN CASE WHEN t.direction = 'debit' THEN t.amountMinor ELSE -t.amountMinor END ELSE 0 END) AS spentMinor
        FROM transactions t LEFT JOIN payees p ON p.userId = t.userId AND p.name = t.payeeKey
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
          spentMinor: number;
        }>(),
    ]);
    const payees = new Map(assignments.results.map(({ name, group }) => [name, group]));
    const items = rows.results
      .slice(0, limit)
      .map((row) => ({ ...row, suggestedGroupId: suggestGroup(row.payeeKey, payees) }));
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

  async groups() {
    const preferences = await this.ledger.preferences();
    return {
      groupVersion: await this.changes.version(),
      groups: groups.map((group) => ({
        ...group,
        selected: preferences.groups.includes(group.id),
        countsInSpent: group.id !== "own",
        writableByAi: group.id !== "own",
      })),
    };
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
      everydayMinor: data.everydayMinor,
      bigMinor: data.bigMinor,
      normalMinor: data.normalMinor,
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
