// Test support: one mailbox over the memory adapter and the fake Gmail, with a switch at every
// call a job makes to the outside, so a test can fail or kill exactly one of them.
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { makeStore, StoreError } from "../core/commit.ts";
import { Mailboxes } from "../core/mailboxes.ts";
import type { Sender } from "../core/model.ts";
import {
  Ai,
  AiUnavailable,
  AiUnreadable,
  CurrentOwner,
  Fx,
  FxUnavailable,
  Gmail,
  Store,
  type Adapter,
} from "../core/services.ts";
import { fakeGoogle, passed, type FakeMail, type GoogleCall } from "../ingest/fake-google.ts";
import { googleGmail, seal, tokensContext } from "../ingest/gmail.ts";
import { syncMailbox, type Step } from "../ingest/sync.ts";
import { makeMemory } from "./memory.ts";

export const mailbox = "kotak@contoh.test";
const key = Buffer.alloc(32, 7).toString("base64url");
export const start = Date.parse("2026-12-10T00:00:00Z");
export const minute = 60_000;
export const day = 24 * 60 * minute;
export const bank: Sender = { kind: "domain", domain: "bank.test" };

export type Call =
  | GoogleCall
  | { readonly kind: "gemini"; readonly id: string }
  /** The commit that would write an email's source. */
  | { readonly kind: "commit" };

/** `fail` is a 500, or a D1 error for a commit. `kill` ends the job there with nothing said. */
export type Outcome = "fail" | "kill" | void;

export const fromBank = (id: string, over: Partial<FakeMail> = {}): FakeMail => ({
  id,
  from: "alerts@bank.test",
  subject: "Bukti",
  receivedAt: start - minute,
  labels: ["INBOX"],
  authentication: [passed("bank.test")],
  size: 100,
  text: `Kode ${id}`,
  ...over,
});

export async function syncWorld(mails: ReadonlyArray<FakeMail>, pageSize = 100) {
  const harness = makeMemory();
  const google = fakeGoogle(mailbox);
  google.state.pageSize = pageSize;
  for (const mail of mails) google.mails.set(mail.id, mail);
  const tokens = { accessToken: "", refreshToken: "refresh", expiresAt: 0 };
  harness.connectMailbox("alice", {
    connectionId: "c",
    emailAddress: mailbox,
    consentFrom: start - 30 * day,
    tokens: await seal(key, JSON.stringify(tokens), tokensContext("alice", "c")),
  });

  const calls: Call[] = [];
  const world = {
    google,
    calls,
    now: start,
    /** Decides what each call does. */
    fault: (_call: Call): Outcome => {},
    killed: () => {},
  };

  const meet = <A, E, R>(
    call: Call,
    go: Effect.Effect<A, E, R>,
    failure: E,
  ): Effect.Effect<A, E, R> =>
    Effect.suspend(() => {
      calls.push(call);
      const outcome = world.fault(call);
      if (outcome === "kill") {
        world.killed();
        return Effect.never;
      }
      return outcome === "fail" ? Effect.fail(failure) : go;
    });

  const adapter: Adapter = {
    ...harness.adapter,
    append: (write) =>
      write.entries.some((entry) => entry.entity === "source")
        ? meet(
            { kind: "commit" },
            harness.adapter.append(write),
            new StoreError({ operation: "append", detail: "D1 is down" }),
          )
        : harness.adapter.append(write),
  };

  const services = Layer.mergeAll(
    Layer.succeed(Store, makeStore(adapter)),
    Layer.succeed(Mailboxes, harness.mailboxes),
    Layer.succeed(
      Gmail,
      googleGmail({
        fetch: async (url, init) => {
          const call = google.what(new URL(url));
          calls.push(call);
          const outcome = world.fault(call);
          if (outcome === "kill") {
            world.killed();
            return new Promise<never>(() => {});
          }
          return outcome === "fail"
            ? new Response("{}", { status: 500 })
            : google.answer(new URL(url), init);
        },
        clientId: "client",
        clientSecret: "secret",
        encryptionKey: key,
      }),
    ),
    Layer.succeed(Ai, {
      extract: (input) => {
        const id = /Kode (\w+)/.exec(input.text)?.[1] ?? "";
        const answer = {
          model: "gemini@fake" as const,
          promptVersion: "p",
          extractedAt: 0,
          items: [],
        };
        return meet<typeof answer, AiUnavailable | AiUnreadable, never>(
          { kind: "gemini", id },
          input.text.includes("BURAM")
            ? Effect.fail(new AiUnreadable({ reason: "refused" }))
            : Effect.succeed(answer),
          new AiUnavailable({ reason: "http", httpStatus: 500, googleStatus: null }),
        );
      },
    }),
    Layer.succeed(Fx, {
      rate: () => Effect.fail(new FxUnavailable({ reason: "network", httpStatus: null })),
    }),
  );

  const go = <A, E>(
    effect: Effect.Effect<A, E, CurrentOwner | Store | Mailboxes | Gmail | Ai | Fx>,
  ) =>
    Effect.runPromise(
      TestClock.setTime(world.now).pipe(
        Effect.andThen(effect),
        Effect.provide(services),
        Effect.provideService(CurrentOwner, { id: "alice" }),
        Effect.provide(TestClock.layer()),
      ),
    );

  await go(
    makeStore(harness.adapter).commit({ kind: "owner" }, [
      { op: "set", entity: "settings", set: { senders: [bank] } },
    ]),
  );

  const find = () => go(harness.mailboxes.find());

  /** One job. A killed one is left hanging, as Cloudflare leaves it. */
  const job = (): Promise<Step | "killed"> => {
    const killed = new Promise<"killed">((resolve) => {
      world.killed = () => resolve("killed");
    });
    return Promise.race([go(syncMailbox("c")), killed]);
  };

  /** Cron over `days` days, four times a day, each queued job run. */
  const days = async (count: number) => {
    for (let tick = 0; tick < count * 4; tick++) {
      world.now += day / 4;
      for (let jobs = 0; jobs < 1_000; jobs++) {
        const step = await job();
        if (step === "killed" || !step.again) break;
      }
    }
  };

  /** What became of each mail that has a source. */
  const sources = async () => {
    const { items } = await go(harness.adapter.changes({ limit: 500 }));
    const found = new Map<string, "read" | "unread">();
    for (const change of items)
      for (const entry of change.entries)
        if (entry.entity === "source" && entry.after.source.kind === "gmail")
          found.set(entry.after.source.messageId, entry.after.extraction ? "read" : "unread");
    return Object.fromEntries(found);
  };

  return Object.assign(world, {
    harness,
    go,
    find,
    job,
    days,
    sources,
    disconnect: () => harness.disconnectGmail("alice"),
  });
}
