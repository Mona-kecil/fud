// Prices the rows that wait for a rate. Cron calls it.
import { Clock, Effect, Result } from "effect";
import { localDate } from "../core/calendar.ts";
import { Conflict, type Edit } from "../core/commit.ts";
import { toIdr } from "../core/convert.ts";
import type { Actor, Transaction } from "../core/model.ts";
import { Fx, Store, type FxUnavailable, type Rate, type TxCursor } from "../core/services.ts";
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

/** A failure every date of the currency will meet. Any other says something about one date. */
const meetsEveryDate = ({ reason, httpStatus }: FxUnavailable) =>
  reason === "unserved" ||
  reason === "network" ||
  reason === "timeout" ||
  (reason === "http" && httpStatus !== null && (httpStatus === 429 || httpStatus >= 500));

const hourMs = 3_600_000;

/** Each hour starts further down the list, so dates that keep failing cannot hold the rest back. */
function inTurn<A>(list: ReadonlyArray<A>, now: number, step: number): ReadonlyArray<A> {
  const start = list.length && (Math.floor(now / hourMs) * step) % list.length;
  return [...list.slice(start), ...list.slice(0, start)];
}

/** Rupiah needs no rate. The Owner's rate and the bank's own figure stand. */
const priced = ({ money, idr }: Transaction) =>
  money.currency === "IDR" || (idr !== null && idr.rateSource !== "frankfurter");

/** Retries the rows in `pending: fx` and asks for at most `lookups` rates. */
export const settleFx = (lookups = 5) =>
  Effect.gen(function* () {
    const store = yield* Store;
    const fx = yield* Fx;
    const now = yield* Clock.currentTimeMillis;
    const rates = new Map<string, Rate>();
    /** Currencies, and dates of one, that this run will not ask again. */
    const failed = new Set<string>();
    let asked = 0;
    /** Asks that cost no call. Each still costs D1 two statements, and a job has fifty. */
    let free = 0;

    for (let attempt = 0; attempt < attempts; attempt++) {
      const { head, settings } = yield* store.basis();
      const today = localDate(now, settings.zone);
      const waiting = (yield* pendingRows).filter((row) => row.pendingReason === "fx");
      const post = { status: "posted", pendingReason: null } as const;
      const edits: Edit[] = waiting
        .filter(priced)
        .map(({ id, money }) => ({
          op: "set",
          entity: "transaction",
          id,
          set: money.currency === "IDR" ? { ...post, idr: null } : post,
        }));
      const unpriced = waiting.filter((row) => !priced(row));
      for (const row of inTurn(unpriced, now, lookups)) {
        const { currency } = row.money;
        const date = localDate(row.occurredAt, settings.zone);
        const key = rateKey(currency, date);
        // A day that has not come has no rate to ask for.
        if (date > today) continue;
        if (!rates.has(key) && !failed.has(currency) && !failed.has(key) && asked < lookups) {
          asked++;
          const quoted = yield* Effect.result(fx.rate(currency, date));
          if (Result.isSuccess(quoted)) rates.set(key, quoted.success);
          else {
            failed.add(meetsEveryDate(quoted.failure) ? currency : key);
            // A currency known to be unserved costs no call, so the first few use none up.
            if (quoted.failure.reason === "unserved" && free++ < lookups) asked--;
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
            ...post,
            idr: { amount, rate: quoted.rate, rateDate: quoted.date, rateSource: "frankfurter" },
          },
        });
      }
      const outcome = { settled: edits.length, waiting: waiting.length - edits.length };
      if (!edits.length) return outcome;
      // The head pin keeps a rate the Owner typed meanwhile.
      const landed = yield* Effect.result(store.commit(job, edits, { head }));
      if (Result.isSuccess(landed)) return outcome;
      if (landed.failure._tag !== "Conflict") return yield* Effect.fail(landed.failure);
    }
    return yield* new Conflict({ change: null });
  });
