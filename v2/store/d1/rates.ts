import type { D1Database } from "@cloudflare/workers-types";
import { Effect, Schema } from "effect";
import { StoreError } from "../../core/commit.ts";
import { LocalDate } from "../../core/model.ts";
import type { RateCache } from "../../core/services.ts";

const Stored = Schema.Struct({ rate: Schema.String, date: LocalDate });
const decodeStored = Schema.decodeUnknownSync(Stored);

export function makeD1Rates(db: D1Database): RateCache {
  const attempt = <A>(operation: string, use: () => Promise<A>) =>
    Effect.tryPromise({
      try: use,
      catch: () => new StoreError({ operation, detail: "the rate cache call failed" }),
    });
  return {
    get: (currency, date) =>
      attempt("rates.get", async () => {
        const found = await db
          .prepare("SELECT rate, rateDate AS date FROM rates WHERE currency = ?1 AND date = ?2")
          .bind(currency, date)
          .first();
        return found === null ? null : decodeStored(found);
      }),
    // The first rate stored for a day stays: a filed year never changes.
    put: (currency, date, rate) =>
      attempt("rates.put", async () => {
        await db
          .prepare(
            "INSERT INTO rates (currency, date, rate, rateDate) VALUES (?1, ?2, ?3, ?4) ON CONFLICT DO NOTHING",
          )
          .bind(currency, date, rate.rate, rate.date)
          .run();
      }),
    unservedAt: (currency) =>
      attempt("rates.unservedAt", async () => {
        const at = await db
          .prepare("SELECT at FROM unservedCurrencies WHERE currency = ?1")
          .bind(currency)
          .first("at");
        return at === null ? null : Number(at);
      }),
    markUnserved: (currency, at) =>
      attempt("rates.markUnserved", async () => {
        await db
          .prepare(
            "INSERT INTO unservedCurrencies (currency, at) VALUES (?1, ?2) ON CONFLICT (currency) DO UPDATE SET at = excluded.at",
          )
          .bind(currency, at)
          .run();
      }),
  };
}
