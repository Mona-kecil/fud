// Records one read email through the Store.
import { Effect, Result } from "effect";
import { Conflict, type Edit } from "../core/commit.ts";
import type { Actor, Transaction } from "../core/model.ts";
import { Fx, Store, type Rate } from "../core/services.ts";
import { lookupsFor, planRecord, rateKey, readItems, type GmailSource, type Reading } from "./plan.ts";

export type Mail = {
  readonly source: GmailSource;
  readonly reading: Reading;
  /** Fresh ids for the rows this email may make. */
  readonly ids: {
    readonly source: string;
    readonly transaction: (itemIndex: number) => string;
  };
};

const ingest: Actor = { kind: "system", job: "ingest" };

/** How often a moved head sends the plan back to be read again. The queue handles the rest. */
export const attempts = 3;

/** A rate can cost five D1 statements, and a job has fifty. The rows past this wait for cron. */
const ratesPerMail = 1;

/** `already` when the Store holds this email, which is success. */
export const record = (mail: Mail, gmailConnectionId: string) =>
  Effect.gen(function* () {
    const store = yield* Store;
    const fx = yield* Fx;
    // Kept across attempts: a rate is asked once.
    const rates = new Map<string, Rate | null>();

    for (let attempt = 0; attempt < attempts; attempt++) {
      // The head first: whatever is read after it is checked against it.
      const basis = yield* store.basis();
      const items = readItems(mail.source, mail.reading, basis.settings);
      const lookups = lookupsFor(items);
      const nearby = yield* store.nearby(lookups.nearby);
      const sources = yield* store.sourcesById(sourceIdsOf(nearby.rows));
      for (const { currency, date } of lookups.rates) {
        const key = rateKey(currency, date);
        if (rates.has(key) || rates.size >= ratesPerMail) continue;
        rates.set(
          key,
          yield* fx
            .rate(currency, date)
            .pipe(Effect.catchTag("FxUnavailable", () => Effect.succeed(null))),
        );
      }
      const edits: ReadonlyArray<Edit> = planRecord({
        sourceId: mail.ids.source,
        source: mail.source,
        reading: mail.reading,
        ledger: { basis, nearby, sources },
        rates,
        transactionId: mail.ids.transaction,
        now: yield* Effect.clockWith((clock) => clock.currentTimeMillis),
      });
      const landed = yield* Effect.result(
        store.commit(ingest, edits, { gmailConnectionId, head: basis.head }),
      );
      if (Result.isSuccess(landed)) return "recorded" as const;
      const error = landed.failure;
      if (error._tag === "Duplicate" && error.entity === "source") return "already" as const;
      if (error._tag !== "Conflict") return yield* Effect.fail(error);
    }
    return yield* new Conflict({ change: null });
  });

const sourceIdsOf = (rows: ReadonlyArray<Transaction>) => [
  ...new Set(rows.flatMap((row) => [row.sourceId, ...row.alsoSourceIds])),
];
