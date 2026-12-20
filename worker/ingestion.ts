import type { D1Database } from "@cloudflare/workers-types";
import { suggestGroup } from "../domain/groupSuggestion";
import type { GroupId } from "../domain/groups";
import {
  dateWarning,
  draftInput,
  draftLine,
  draftStatus,
  draftUpdateInput,
  findSoftDuplicates,
  resolveOccurredAt,
  sourceKind,
  storedDraftPayload,
  type DraftInput,
  type DraftStatus,
  type DraftUpdateInput,
  type DateWarning,
  type DraftView,
  type DuplicateCandidate,
  type StoredDraftPayload,
} from "../domain/ingestion";
import { payeeKey } from "../domain/payee";
import { ignoreEvents, type Track } from "./analytics";
import { HttpError } from "./errors";
import { GroupChanges } from "./group-changes";
import type { McpOwner } from "./mcp-auth";

const DRAFT_TTL_MS = 24 * 60 * 60 * 1000;

type SourceRow = {
  id: string;
  kind: string;
  status: string;
  consentId: string | null;
  grantGeneration: number | null;
  r2Key: string | null;
  extraction: string;
  transactionId: string | null;
  createdAt: number;
  updatedAt: number;
  expiresAt: number;
};

type ExistingTransactionRow = {
  id: string;
  amountMinor: number;
  currency: string;
  direction: "debit" | "credit";
  counterparty: string;
  payeeKey: string;
  occurredAt: number;
};

function toDraftView(row: SourceRow): DraftView {
  const payload = storedDraftPayload.parse(JSON.parse(row.extraction));
  return {
    id: row.id,
    kind: sourceKind.parse(row.kind),
    status: draftStatus.parse(row.status),
    transactionId: row.transactionId,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    expiresAt: row.expiresAt,
    payeeKey: payeeKey(payload.counterparty),
    amountMinor: payload.amountMinor,
    currency: payload.currency,
    direction: payload.direction,
    counterparty: payload.counterparty,
    occurredDate: payload.occurredDate,
    occurredTime: payload.occurredTime,
    occurredAt: payload.occurredAt,
    suggestedGroupId: payload.suggestedGroupId,
    suggestionSource: payload.suggestionSource,
    paymentMethod: payload.paymentMethod,
    notes: payload.notes,
    confidence: payload.confidence,
    hasMedia: row.r2Key !== null,
  };
}

function requireCurrentGrant(
  row: SourceRow,
  grant: { consentId: string; generation: number } | null,
) {
  if (
    grant &&
    row.consentId !== null &&
    (row.consentId !== grant.consentId || row.grantGeneration !== grant.generation)
  )
    throw new HttpError(403, "AI access changed after this draft was made. Make a new draft.");
}

// Committed rows stay: transactions cascade-delete with their source.
export async function pruneStaleDrafts(db: D1Database, now: number) {
  await db
    .prepare("DELETE FROM ingestionSources WHERE status IN ('draft', 'rejected') AND expiresAt < ?")
    .bind(now)
    .run();
}

type DraftResult = {
  draft: DraftView;
  duplicates: DuplicateCandidate[];
  dateWarning: DateWarning | null;
  summaryText: string;
};

function draftResult(
  draft: DraftView,
  duplicates: DuplicateCandidate[],
  warning: DateWarning | null,
): DraftResult {
  return {
    draft,
    duplicates,
    dateWarning: warning,
    summaryText: draftLine(draft, draft.suggestedGroupId),
  };
}

function stagedPayload(
  input: DraftInput,
  payees: Map<string, GroupId>,
  now: number,
  byAi: boolean,
): StoredDraftPayload {
  const occurredTime = input.occurredTime ?? null;
  const occurredAt =
    input.occurredAt ??
    resolveOccurredAt({ date: input.occurredDate, time: occurredTime, receivedAt: now });
  let suggestedGroupId = input.suggestedGroupId ?? null;
  let suggestionSource = input.suggestionSource ?? (suggestedGroupId ? "owner" : null);
  if (suggestedGroupId === null) {
    const existingGroup = payees.get(payeeKey(input.counterparty)) ?? null;
    if (existingGroup && !(byAi && existingGroup === "own")) {
      suggestedGroupId = existingGroup;
      suggestionSource = "deterministic";
    } else {
      const deterministic = suggestGroup(payeeKey(input.counterparty), payees);
      if (deterministic) {
        suggestedGroupId = deterministic;
        suggestionSource = "deterministic";
      }
    }
  }
  return {
    amountMinor: input.amountMinor,
    currency: input.currency,
    direction: input.direction,
    counterparty: input.counterparty,
    occurredDate: input.occurredDate,
    occurredTime,
    occurredAt,
    suggestedGroupId,
    suggestionSource,
    paymentMethod: input.paymentMethod ?? null,
    notes: input.notes ?? null,
    confidence: input.confidence ?? null,
    reference: input.reference ?? null,
  };
}

export class Ingestion {
  private readonly changes: GroupChanges;

  constructor(
    private readonly db: D1Database,
    private readonly userId: string,
    private readonly track: Track = ignoreEvents,
  ) {
    this.changes = new GroupChanges(db, userId);
  }

  private async payees(): Promise<Map<string, GroupId>> {
    const { results } = await this.db
      .prepare('SELECT name, "group" FROM payees WHERE userId = ?')
      .bind(this.userId)
      .all<{ name: string; group: GroupId }>();
    return new Map(results.map(({ name, group }) => [name, group]));
  }

  private async checkDuplicates(payload: StoredDraftPayload): Promise<DuplicateCandidate[]> {
    const dayWindow = 24 * 60 * 60 * 1000;
    const { results } = await this.db
      .prepare(
        `SELECT _id AS id, amountMinor, currency, direction, counterparty, payeeKey, occurredAt
         FROM liveTransactions
         WHERE userId = ? AND currency = ? AND amountMinor = ? AND occurredAt >= ? AND occurredAt <= ?
         ORDER BY occurredAt DESC LIMIT 20`,
      )
      .bind(
        this.userId,
        payload.currency,
        payload.amountMinor,
        payload.occurredAt - dayWindow,
        payload.occurredAt + dayWindow,
      )
      .all<ExistingTransactionRow>();
    return findSoftDuplicates(payload, results);
  }

  private async requireWriteGrant(caller: McpOwner) {
    const grant = await this.changes.grant(caller);
    if (grant.access !== "write")
      throw new HttpError(403, "Enable write access for this AI connection in Fud Settings.");
    return grant;
  }

  private async readRow(id: string): Promise<SourceRow> {
    const row = await this.db
      .prepare(
        `SELECT id, kind, status, consentId, grantGeneration, r2Key, extraction, transactionId, createdAt, updatedAt, expiresAt
         FROM ingestionSources WHERE userId = ? AND id = ?`,
      )
      .bind(this.userId, id)
      .first<SourceRow>();
    if (!row) throw new HttpError(404, "Draft not found.");
    return row;
  }

  async createDraft(
    rawInput: DraftInput,
    options: { caller?: McpOwner; id?: string; now?: number } = {},
  ): Promise<DraftResult> {
    const { id, ...rest } = options;
    const [result] = await this.createDrafts([rawInput], { ...rest, ids: id ? [id] : undefined });
    return result;
  }

  // One batch writes every row or none. A failed media upload releases its link for retry,
  // so a partial write would leave duplicate drafts behind.
  async createDrafts(
    rawInputs: DraftInput[],
    options: { caller?: McpOwner; ids?: string[]; now?: number } = {},
  ): Promise<DraftResult[]> {
    const inputs = rawInputs.map((input) => draftInput.parse(input));
    const grant = options.caller ? await this.requireWriteGrant(options.caller) : null;
    if (options.caller && inputs.some((input) => input.suggestedGroupId === "own"))
      throw new HttpError(403, "My accounts can only be changed in Fud.");
    if (inputs.length === 0) return [];

    const now = options.now ?? Date.now();
    const payees = inputs.some((input) => (input.suggestedGroupId ?? null) === null)
      ? await this.payees()
      : new Map<string, GroupId>();
    const staged = inputs.map((input, index) => ({
      id: options.ids?.[index] ?? crypto.randomUUID(),
      kind: input.kind,
      payload: stagedPayload(input, payees, now, options.caller !== undefined),
    }));
    await this.db.batch(
      staged.map(({ id, kind, payload }) =>
        this.db
          .prepare(
            `INSERT INTO ingestionSources
             (userId, id, kind, status, consentId, grantGeneration, r2Key, extraction, transactionId, createdAt, updatedAt, expiresAt)
             VALUES (?, ?, ?, 'draft', ?, ?, NULL, ?, NULL, ?, ?, ?)`,
          )
          .bind(
            this.userId,
            id,
            kind,
            grant?.consentId ?? null,
            grant?.generation ?? null,
            JSON.stringify(payload),
            now,
            now,
            now + DRAFT_TTL_MS,
          ),
      ),
    );

    return Promise.all(
      staged.map(async ({ id, payload }) => {
        const row = await this.readRow(id);
        const duplicates = await this.checkDuplicates(payload);
        return draftResult(toDraftView(row), duplicates, dateWarning(payload.occurredAt, now));
      }),
    );
  }

  async listDrafts(
    options: { status?: DraftStatus; limit?: number; now?: number } = {},
  ): Promise<DraftView[]> {
    const status = options.status ?? "draft";
    const now = options.now ?? Date.now();
    const limit = Math.min(Math.max(options.limit ?? 20, 1), 50);
    const { results } = await this.db
      .prepare(
        `SELECT id, kind, status, consentId, grantGeneration, r2Key, extraction, transactionId, createdAt, updatedAt, expiresAt
         FROM ingestionSources
         WHERE userId = ? AND status = ? AND (status <> 'draft' OR expiresAt > ?)
         AND (status <> 'committed' OR EXISTS (SELECT 1 FROM liveTransactions t
           WHERE t.userId = ingestionSources.userId AND t._id = ingestionSources.transactionId))
         ORDER BY createdAt DESC, id DESC LIMIT ?`,
      )
      .bind(this.userId, status, now, limit)
      .all<SourceRow>();
    return results.map(toDraftView);
  }

  async updateDraft(
    rawInput: DraftUpdateInput,
    options: { caller?: McpOwner; now?: number } = {},
  ): Promise<DraftResult> {
    const input = draftUpdateInput.parse(rawInput);
    const grant = options.caller ? await this.requireWriteGrant(options.caller) : null;
    if (options.caller && input.suggestedGroupId === "own")
      throw new HttpError(403, "My accounts can only be changed in Fud.");

    const now = options.now ?? Date.now();
    const row = await this.readRow(input.id);
    if (row.status !== "draft") throw new HttpError(409, `This draft is already ${row.status}.`);
    if (row.expiresAt <= now) throw new HttpError(409, "This draft expired. Create a new one.");
    requireCurrentGrant(row, grant);

    const current = storedDraftPayload.parse(JSON.parse(row.extraction));
    const nextDate = input.occurredDate ?? current.occurredDate;
    const nextTime = input.occurredTime ?? current.occurredTime;
    const nextOccurredAt =
      input.occurredAt ??
      (input.occurredDate !== undefined || input.occurredTime !== undefined
        ? resolveOccurredAt({ date: nextDate, time: nextTime, receivedAt: now })
        : current.occurredAt);
    const nextCounterparty = input.counterparty ?? current.counterparty;

    let nextGroup =
      input.suggestedGroupId !== undefined ? input.suggestedGroupId : current.suggestedGroupId;
    let nextSuggestionSource =
      input.suggestedGroupId !== undefined
        ? input.suggestedGroupId === null
          ? null
          : ("owner" as const)
        : current.suggestionSource;

    if (input.counterparty !== undefined && input.suggestedGroupId === undefined) {
      const payees = await this.payees();
      const matched =
        payees.get(payeeKey(nextCounterparty)) ?? suggestGroup(payeeKey(nextCounterparty), payees);
      if (matched && !(options.caller && matched === "own")) {
        nextGroup = matched;
        nextSuggestionSource = "deterministic";
      }
    }

    const updated: StoredDraftPayload = {
      amountMinor: input.amountMinor ?? current.amountMinor,
      currency: input.currency ?? current.currency,
      direction: input.direction ?? current.direction,
      counterparty: nextCounterparty,
      occurredDate: nextDate,
      occurredTime: nextTime,
      occurredAt: nextOccurredAt,
      suggestedGroupId: nextGroup,
      suggestionSource: nextSuggestionSource,
      paymentMethod:
        input.paymentMethod !== undefined ? input.paymentMethod : current.paymentMethod,
      notes: input.notes !== undefined ? input.notes : current.notes,
      confidence: current.confidence,
      reference: input.reference !== undefined ? input.reference : current.reference,
    };

    const result = await this.db
      .prepare(
        `UPDATE ingestionSources SET extraction = ?, updatedAt = ?
         WHERE userId = ? AND id = ? AND status = 'draft' AND expiresAt > ?`,
      )
      .bind(JSON.stringify(updated), now, this.userId, input.id, now)
      .run();
    if (!result.meta.changes)
      throw new HttpError(409, "Draft could not be updated. Refresh and try again.");

    const refreshed = await this.readRow(input.id);
    const duplicates = await this.checkDuplicates(updated);
    return draftResult(toDraftView(refreshed), duplicates, dateWarning(nextOccurredAt, now));
  }

  private async committed(
    draft: DraftView,
    transactionId: string,
    alreadyCommitted: boolean,
    unsaved: GroupId | null = draft.suggestedGroupId,
  ) {
    const saved = await this.db
      .prepare('SELECT "group" FROM payees WHERE userId = ? AND name = ?')
      .bind(this.userId, draft.payeeKey)
      .first<{ group: GroupId }>();
    const line = draftLine(draft, saved?.group ?? unsaved);
    return { draft, transactionId, alreadyCommitted, summaryText: `Tercatat: ${line}` };
  }

  async commitDraft(
    id: string,
    options: {
      allowDuplicate?: boolean;
      confirmDate?: boolean;
      groupId?: GroupId | null;
      caller?: McpOwner;
      now?: number;
    } = {},
  ): Promise<{
    draft: DraftView;
    transactionId: string;
    alreadyCommitted: boolean;
    summaryText: string;
  }> {
    const grant = options.caller ? await this.requireWriteGrant(options.caller) : null;
    if (options.caller && options.groupId === "own")
      throw new HttpError(403, "My accounts can only be changed in Fud.");

    const now = options.now ?? Date.now();
    const row = await this.readRow(id);
    if (row.status === "committed" && row.transactionId) {
      // A deleted Transaction keeps its source committed: the prune removes rejected
      // sources, and its cascade would erase the deletion mark.
      const deleted = await this.db
        .prepare(
          "SELECT 1 FROM transactions WHERE userId = ? AND _id = ? AND deletedAt IS NOT NULL",
        )
        .bind(this.userId, row.transactionId)
        .first();
      if (deleted) throw new HttpError(409, "This draft's Transaction was deleted.");
      return this.committed(toDraftView(row), row.transactionId, true);
    }
    if (row.status === "rejected") throw new HttpError(409, "This draft was already rejected.");
    if (row.expiresAt <= now) throw new HttpError(409, "This draft expired. Create a new one.");
    requireCurrentGrant(row, grant);

    const payload = storedDraftPayload.parse(JSON.parse(row.extraction));
    const warning = dateWarning(payload.occurredAt, now);
    if (warning && !options.confirmDate) throw new HttpError(409, warning.message);
    const duplicates = await this.checkDuplicates(payload);
    if (duplicates.length > 0 && !options.allowDuplicate)
      throw new HttpError(
        409,
        "Possible duplicate Transaction found. Confirm with allowDuplicate to save anyway.",
      );

    const transactionId = crypto.randomUUID();
    const normalizedKey = payeeKey(payload.counterparty);
    const parserId = `ingest:${row.kind}`;
    const grantGuard = grant
      ? "AND EXISTS (SELECT 1 FROM mcpGrants g WHERE g.userId = ingestionSources.userId AND g.consentId = ? AND g.clientId = ? AND g.access = 'write' AND g.generation = ?)"
      : "";
    const grantArgs = grant ? [grant.consentId, grant.clientId, grant.generation] : [];

    const statements = [
      this.db
        .prepare(
          `UPDATE ingestionSources
           SET status = 'committed', transactionId = ?, updatedAt = ?
           WHERE userId = ? AND id = ? AND status = 'draft' AND expiresAt > ? ${grantGuard}
           RETURNING id`,
        )
        .bind(transactionId, now, this.userId, id, now, ...grantArgs),
      this.db
        .prepare(
          `INSERT INTO transactions
           (userId, _id, _creationTime, emailId, sourceId, amountMinor, currency, direction, counterparty, payeeKey, occurredAt, parserId, reference, bankTransfer, receivedMoney)
           SELECT userId, ?, ?, NULL, id, ?, ?, ?, ?, ?, ?, ?, ?, 0, 0
           FROM ingestionSources
           WHERE userId = ? AND id = ? AND status = 'committed' AND transactionId = ?
           ON CONFLICT (userId, sourceId) DO NOTHING
           RETURNING _id`,
        )
        .bind(
          transactionId,
          now,
          payload.amountMinor,
          payload.currency,
          payload.direction,
          payload.counterparty,
          normalizedKey,
          payload.occurredAt,
          parserId,
          payload.reference,
          this.userId,
          id,
          transactionId,
        ),
    ];

    // Omitted groupId saves the draft's suggestion; an explicit null assigns nothing.
    const requested = options.groupId === undefined ? payload.suggestedGroupId : options.groupId;
    const assignGroup = options.caller && requested === "own" ? null : requested;
    const existingPayee =
      assignGroup !== null
        ? await this.db
            .prepare('SELECT "group" FROM payees WHERE userId = ? AND name = ?')
            .bind(this.userId, normalizedKey)
            .first<{ group: GroupId }>()
        : null;
    if (assignGroup !== null && existingPayee === null) {
      const ownerConfirmed = options.caller ? 0 : 1;
      statements.push(
        this.db
          .prepare(
            `INSERT INTO payees (userId, name, "group", ownerConfirmed)
             SELECT ?, ?, ?, ?
             WHERE EXISTS (
               SELECT 1 FROM ingestionSources
               WHERE userId = ? AND id = ? AND status = 'committed' AND transactionId = ?
             )
             AND NOT EXISTS (
               SELECT 1 FROM payees WHERE userId = ? AND name = ?
             )`,
          )
          .bind(
            this.userId,
            normalizedKey,
            assignGroup,
            ownerConfirmed,
            this.userId,
            id,
            transactionId,
            this.userId,
            normalizedKey,
          ),
        this.db
          .prepare(
            `INSERT INTO ownerGroupVersions (userId, version)
             SELECT ?, 1
             WHERE EXISTS (
               SELECT 1 FROM payees WHERE userId = ? AND name = ? AND "group" = ?
             )
             ON CONFLICT (userId) DO UPDATE SET version = version + 1`,
          )
          .bind(this.userId, this.userId, normalizedKey, assignGroup),
      );
    }

    try {
      const results = await this.db.batch<{ id?: string; _id?: string }>(statements);
      const claimed = results[0].results.length > 0;
      const inserted = results[1].results.length > 0;
      if (!claimed || !inserted) {
        const latest = await this.readRow(id);
        if (latest.status === "committed" && latest.transactionId) {
          return this.committed(toDraftView(latest), latest.transactionId, true);
        }
        throw new HttpError(409, "Draft could not be committed. Check access or expiration.");
      }
      const committed = toDraftView(await this.readRow(id));
      this.track({
        name: "payment_added",
        source: committed.kind,
        via: options.caller ? "ai" : "app",
      });
      return this.committed(committed, transactionId, false, assignGroup);
    } catch (error) {
      if (error instanceof HttpError) throw error;
      if (
        error instanceof Error &&
        /UNIQUE constraint failed: transactions\.userId, transactions\.reference/i.test(
          error.message,
        )
      ) {
        throw new HttpError(
          409,
          "A Transaction with this reference exists or was deleted. Set reference to null with update_draft to save it.",
        );
      }
      throw error;
    }
  }

  async rejectDraft(
    id: string,
    options: { caller?: McpOwner; now?: number } = {},
  ): Promise<DraftView> {
    const grant = options.caller ? await this.requireWriteGrant(options.caller) : null;
    const now = options.now ?? Date.now();
    const row = await this.readRow(id);
    if (row.status === "rejected") return toDraftView(row);
    if (row.status === "committed")
      throw new HttpError(409, "Committed drafts cannot be rejected.");
    requireCurrentGrant(row, grant);
    await this.db
      .prepare(
        "UPDATE ingestionSources SET status = 'rejected', updatedAt = ? WHERE userId = ? AND id = ? AND status = 'draft'",
      )
      .bind(now, this.userId, id)
      .run();
    return toDraftView(await this.readRow(id));
  }
}
