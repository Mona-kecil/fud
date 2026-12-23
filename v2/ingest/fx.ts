import { Clock, Effect, Schema, type Context, type Duration } from "effect";
import { addDays } from "../core/calendar.ts";
import { LocalDate } from "../core/model.ts";
import { Fx, FxUnavailable, type Rate, type RateCache } from "../core/services.ts";

export type FxFetch = (url: string, init: RequestInit) => Promise<Response>;

const endpoint = "https://api.frankfurter.dev/v1";

const Quote = Schema.Struct({
  base: Schema.String,
  date: LocalDate,
  rates: Schema.Struct({ IDR: Schema.Number.check(Schema.isGreaterThan(0)) }),
});
const decodeQuote = Schema.decodeUnknownOption(Schema.fromJsonString(Quote));

/** The figure as the service wrote it. A parsed number is a float, and money is not. */
const written = /"IDR"\s*:\s*([0-9.eE+-]+)/;

const weekMs = 7 * 86_400_000;
const recentDays = 30;

const unavailable = (reason: FxUnavailable["reason"], httpStatus: number | null = null) =>
  new FxUnavailable({ reason, httpStatus });

/** `Fx` over Frankfurter, through a cache. It does not retry: cron does. */
export function frankfurterFx(options: {
  readonly fetch: FxFetch;
  readonly cache: RateCache;
  readonly timeout?: Duration.Input;
}): Context.Service.Shape<typeof Fx> {
  const today = Clock.currentTimeMillis.pipe(
    Effect.map((now) => new Date(now).toISOString().slice(0, 10) as LocalDate),
  );
  const ask = (currency: string, date: LocalDate) =>
    Effect.gen(function* () {
      const response = yield* Effect.tryPromise({
        try: async (signal) => {
          const url = `${endpoint}/${date}?base=${encodeURIComponent(currency)}&symbols=IDR`;
          const reply = await options.fetch(url, { signal });
          return { ok: reply.ok, status: reply.status, body: await reply.text() };
        },
        catch: () => unavailable("network"),
      }).pipe(
        Effect.timeoutOrElse({
          duration: options.timeout ?? "10 seconds",
          orElse: () => Effect.fail(unavailable("timeout")),
        }),
      );
      if (!response.ok) {
        // A recent day that is over and not found is a currency the service does not quote.
        // Today may only be early, and an old day may be older than the currency's rates.
        const day = yield* today;
        if (response.status === 404 && date < day && date >= addDays(day, -recentDays))
          yield* options.cache
            .markUnserved(currency, yield* Clock.currentTimeMillis)
            .pipe(Effect.catchTag("StoreError", () => Effect.void));
        return yield* Effect.fail(unavailable("http", response.status));
      }
      const quote = decodeQuote(response.body);
      const figure = written.exec(response.body)?.[1];
      if (quote._tag === "None" || quote.value.base !== currency || figure === undefined)
        return yield* Effect.fail(unavailable("badResponse", response.status));
      return { rate: figure, date: quote.value.date } satisfies Rate;
    });

  const rate = (
    currency: string,
    date: LocalDate,
  ): Effect.Effect<Rate, FxUnavailable> =>
    Effect.gen(function* () {
      // A broken cache costs a call. It never blocks a rate.
      const cached = yield* options.cache
        .get(currency, date)
        .pipe(Effect.catchTag("StoreError", () => Effect.succeed(null)));
      if (cached) return cached;
      const unserved = yield* options.cache
        .unservedAt(currency)
        .pipe(Effect.catchTag("StoreError", () => Effect.succeed(null)));
      if (unserved !== null && (yield* Clock.currentTimeMillis) - unserved < weekMs)
        return yield* Effect.fail(unavailable("unserved"));
      const quoted = yield* ask(currency, date).pipe(
        Effect.tapError(({ httpStatus }) =>
          Effect.gen(function* () {
            // Yesterday tells a date the service lacks from a currency it lacks. Without that,
            // every old row of the currency would cost a call an hour, for good.
            const day = yield* today;
            if (httpStatus === 404 && date < addDays(day, -recentDays))
              yield* Effect.ignore(rate(currency, addDays(day, -1)));
          }),
        ),
      );
      // Before a day's rate is out, the service answers with an older one. Do not keep that.
      if (quoted.date === date || date < (yield* today))
        yield* options.cache
          .put(currency, date, quoted)
          .pipe(Effect.catchTag("StoreError", () => Effect.void));
      return quoted;
    });

  return { rate };
}
