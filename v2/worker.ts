// The one place that picks adapters. Cron only queues jobs; each job does one thing for one
// Owner. HTTP and MCP come later.
import type { D1Database, Fetcher, MessageBatch, Queue } from "@cloudflare/workers-types";
import { Cause, Effect, Layer, Schema } from "effect";
import { makeStore } from "./core/commit.ts";
import { Mailboxes } from "./core/mailboxes.ts";
import { Ai, CurrentOwner, Fx, Gmail, Store } from "./core/services.ts";
import { frankfurterFx } from "./ingest/fx.ts";
import { geminiAi } from "./ingest/gemini.ts";
import { googleGmail } from "./ingest/gmail.ts";
import { settleFx } from "./ingest/settle.ts";
import { syncMailbox } from "./ingest/sync.ts";
import { warm } from "./ingest/warm.ts";
import { makeD1 } from "./store/d1/adapter.ts";
import { makeD1Mailboxes } from "./store/d1/mailboxes.ts";
import { makeD1Rates } from "./store/d1/rates.ts";

export type Env = {
  readonly DB: D1Database;
  readonly JOBS: Queue<Job>;
  /** fud-gemini, which is placed where Gemini answers. */
  readonly GEMINI_EGRESS: Fetcher;
  // Secrets.
  readonly GEMINI_API_KEY: string;
  readonly GMAIL_CLIENT_ID: string;
  readonly GMAIL_CLIENT_SECRET: string;
  readonly TOKEN_ENCRYPTION_KEY: string;
};

/** A message holds ids and nothing else. The database holds the progress. */
export const Job = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("mail"),
    ownerId: Schema.String,
    connectionId: Schema.String,
  }),
  Schema.Struct({ kind: Schema.Literal("fx"), ownerId: Schema.String }),
]);
export type Job = typeof Job.Type;
const decodeJob = Schema.decodeUnknownOption(Job);

warm();

const services = (env: Env) =>
  Layer.mergeAll(
    Layer.succeed(Store, makeStore(makeD1(env.DB))),
    Layer.succeed(Mailboxes, makeD1Mailboxes(env.DB)),
    Layer.succeed(
      Gmail,
      googleGmail({
        fetch: (url, init) => fetch(url, init),
        clientId: env.GMAIL_CLIENT_ID,
        clientSecret: env.GMAIL_CLIENT_SECRET,
        encryptionKey: env.TOKEN_ENCRYPTION_KEY,
      }),
    ),
    Layer.succeed(
      Ai,
      geminiAi({
        fetch: (url, init) =>
          env.GEMINI_EGRESS.fetch(url, init as never) as unknown as Promise<Response>,
        apiKey: env.GEMINI_API_KEY,
      }),
    ),
    Layer.succeed(
      Fx,
      frankfurterFx({ fetch: (url, init) => fetch(url, init), cache: makeD1Rates(env.DB) }),
    ),
  );

/** Logs hold tags and ids of nobody: never an error's text, which may quote what it read. */
const report = (event: string, tag: string) => console.log(JSON.stringify({ event, tag }));

const tagOf = (cause: Cause.Cause<unknown>) => {
  const thrown = Cause.squash(cause) as { _tag?: unknown } | null;
  return typeof thrown?._tag === "string" ? thrown._tag : "Defect";
};

const perform = (job: Job, env: Env) =>
  Effect.gen(function* () {
    if (job.kind === "fx") return void (yield* settleFx());
    const step = yield* syncMailbox(job.connectionId);
    if (step.failed !== null) report("mail", step.failed);
    // After the mailbox is free: the next job claims it.
    if (step.again) yield* Effect.promise(() => env.JOBS.send(job));
  }).pipe(Effect.provideService(CurrentOwner, { id: job.ownerId }));

/** Cron queues due and stalled runs, and once an hour the Owners who wait for a rate. */
const tick = (scheduledTime: number, env: Env) =>
  Effect.gen(function* () {
    const mailboxes = yield* Mailboxes;
    const jobs: Job[] = (yield* mailboxes.due()).map((due) => ({ kind: "mail", ...due }));
    if (new Date(scheduledTime).getUTCMinutes() === 0)
      for (const ownerId of yield* mailboxes.awaitingRates()) jobs.push({ kind: "fx", ownerId });
    // A batch takes 100 messages.
    for (let start = 0; start < jobs.length; start += 100)
      yield* Effect.promise(() =>
        env.JOBS.sendBatch(jobs.slice(start, start + 100).map((body) => ({ body }))),
      );
  });

export default {
  fetch: () => new Response(null, { status: 404 }),

  async scheduled(controller: { readonly scheduledTime: number }, env: Env) {
    await Effect.runPromise(
      tick(controller.scheduledTime, env).pipe(
        Effect.provide(services(env)),
        Effect.catchCause((cause) => Effect.sync(() => report("cron", tagOf(cause)))),
      ),
    );
  },

  async queue(batch: MessageBatch<unknown>, env: Env) {
    for (const message of batch.messages) {
      const job = decodeJob(message.body);
      if (job._tag === "Some")
        await Effect.runPromise(
          perform(job.value, env).pipe(
            Effect.provide(services(env)),
            Effect.catchCause((cause) => Effect.sync(() => report("job", tagOf(cause)))),
          ),
        );
      // A retried message would find the same rows. Cron queues what is left.
      message.ack();
    }
  },
};
