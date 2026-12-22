// Prices the rows that wait for a rate. Cron calls it.
import { Effect, Result } from "effect";
import { localDate } from "../core/calendar.ts";
import { Conflict, type Edit } from "../core/commit.ts";
import { toIdr } from "../core/convert.ts";
import type { Actor, Transaction } from "../core/model.ts";
import { Fx, Store, type Rate, type TxCursor } from "../core/services.ts";
import { rateKey } from "./plan.ts";
import { attempts } from "./record.ts";

const job: Actor = { kind: "system", job: "fx" };

const pendingRows = Effect.gen(function* () {
  const store = yield* Store;
  const rows: Transaction[] = [];
  let after: TxCursor | undefined;
  do {
    const page = yield* store.transactions({
      status: "pending",
      limit: 500,
      ...(after ? { after } : {}),
    });
    rows.push(...page.items);
    after = page.next ?? undefined;
  } while (after);
  return rows;
});

/**
 * Retries the rows in `pending: fx` and asks for at most `lookups` rates. A currency that
 * fails is left for the next call, so one nobody quotes cannot use up every call.
 */
export const settleFx = (lookups = 5) =>
  Effect.gen(function* () {
    const store = yield* Store;
    const fx = yield* Fx;
    const rates = new Map<string, Rate>();
    const failed = new Set<string>();
    let asked = 0;

    for (let attempt = 0; attempt < attempts; attempt++) {
      const { head, settings } = yield* store.basis();
      const waiting = (yield* pendingRows).filter((row) => row.pendingReason === "fx");
      const edits: Edit[] = [];
      for (const row of waiting) {
        const { currency } = row.money;
        const date = localDate(row.occurredAt, settings.zone);
        const key = rateKey(currency, date);
        if (!rates.has(key) && !failed.has(currency) && asked < lookups) {
          asked++;
          const quoted = yield* Effect.result(fx.rate(currency, date));
          if (Result.isSuccess(quoted)) rates.set(key, quoted.success);
          else {
            failed.add(currency);
            // A currency known to be unserved costs no call, so it does not use one up.
            if (quoted.failure.reason === "unserved") asked--;
          }
        }
        const quoted = rates.get(key);
        const amount = quoted ? toIdr(row.money, quoted.rate) : null;
        if (!quoted || amount === null) continue;
        edits.push({
          op: "set",
          entity: "transaction",
          id: row.id,
          set: {
            status: "posted",
            pendingReason: null,
            idr: { amount, rate: quoted.rate, rateDate: quoted.date, rateSource: "frankfurter" },
          },
        });
      }
      // The head pin keeps a rate the Owner typed meanwhile.
      const landed = yield* Effect.result(store.commit(job, edits, { head }));
      if (Result.isSuccess(landed))
        return { settled: edits.length, waiting: waiting.length - edits.length };
      if (landed.failure._tag !== "Conflict") return yield* Effect.fail(landed.failure);
    }
    return yield* new Conflict({ change: null });
  });
