// Two rules of a mailbox run, each over every place a fault can start. The window closes over no
// mail that stayed, though offset page tokens shift when one leaves. No outage, wherever it
// starts in a job, leaves a healthy mail unread.
import { gen, property, type Gen } from "@anomaly/tear/pbt";
import { propTest } from "@anomaly/tear/pbt/vitest";
import { Effect, Layer } from "effect";
import { TestClock } from "effect/testing";
import { expect } from "vitest";
import { makeStore } from "../core/commit.ts";
import { dueAfterMs, Mailboxes } from "../core/mailboxes.ts";
import type { Sender } from "../core/model.ts";
import {
  Ai,
  AiUnavailable,
  CurrentOwner,
  Fx,
  FxUnavailable,
  Gmail,
  Store,
} from "../core/services.ts";
import { fakeGoogle, passed } from "../ingest/fake-google.ts";
import { googleGmail, seal, tokensContext } from "../ingest/gmail.ts";
import { syncMailbox } from "../ingest/sync.ts";
import { makeMemory } from "./memory.ts";

const mailbox = "kotak@contoh.test";
const key = Buffer.alloc(32, 7).toString("base64url");
const now = Date.parse("2026-12-10T00:00:00Z");
const day = 86_400_000;
const bank: Sender = { kind: "domain", domain: "bank.test" };
const shop: Sender = { kind: "domain", domain: "shop.test" };

/** What is down for one job. It stays down to the job's end. */
type Outage = "none" | "gemini" | "gmail" | "gmail from the body on";

async function world(domains: ReadonlyArray<"bank.test" | "shop.test">, pageSize: number) {
  const harness = makeMemory();
  const google = fakeGoogle(mailbox);
  google.state.pageSize = pageSize;
  domains.forEach((domain, at) =>
    google.mails.set(`m${at}`, {
      id: `m${at}`,
      from: `alerts@${domain}`,
      subject: "Bukti",
      // The first is the newest, so the order here is the order a search lists.
      receivedAt: now - (at + 1) * 60_000,
      labels: ["INBOX"],
      authentication: [passed(domain)],
      size: 100,
      text: "Halo",
    }),
  );
  const tokens = { accessToken: "", refreshToken: "refresh", expiresAt: 0 };
  harness.connectMailbox("alice", {
    connectionId: "c",
    emailAddress: mailbox,
    consentFrom: now - day,
    tokens: await seal(key, JSON.stringify(tokens), tokensContext("alice", "c")),
  });

  const outage = { now: "none" as Outage, gmailDown: false };
  const services = Layer.mergeAll(
    Layer.succeed(Store, makeStore(harness.adapter)),
    Layer.succeed(Mailboxes, harness.mailboxes),
    Layer.succeed(
      Gmail,
      googleGmail({
        fetch: async (url, init) => {
          const call = google.what(new URL(url));
          if (outage.now === "gmail from the body on" && call.kind === "body")
            outage.gmailDown = true;
          return outage.now === "gmail" || outage.gmailDown
            ? new Response("{}", { status: 500 })
            : google.answer(new URL(url), init);
        },
        clientId: "client",
        clientSecret: "secret",
        encryptionKey: key,
      }),
    ),
    Layer.succeed(Ai, {
      extract: () =>
        Effect.suspend(() =>
          outage.now === "gemini"
            ? Effect.fail(
                new AiUnavailable({ reason: "http", httpStatus: 500, googleStatus: null }),
              )
            : Effect.succeed({
                model: "gemini@fake" as const,
                promptVersion: "p",
                extractedAt: 0,
                items: [],
              }),
        ),
    }),
    Layer.succeed(Fx, {
      rate: () => Effect.fail(new FxUnavailable({ reason: "network", httpStatus: null })),
    }),
  );
  let clock = now;
  const go = <A, E>(
    effect: Effect.Effect<A, E, CurrentOwner | Store | Mailboxes | Gmail | Ai | Fx>,
  ) =>
    Effect.runPromise(
      TestClock.setTime(clock).pipe(
        Effect.andThen(effect),
        Effect.provide(services),
        Effect.provideService(CurrentOwner, { id: "alice" }),
        Effect.provide(TestClock.layer()),
      ),
    );
  const listen = (senders: ReadonlyArray<Sender>) =>
    go(
      makeStore(harness.adapter).commit({ kind: "owner" }, [
        { op: "set", entity: "settings", set: { senders } },
      ]),
    );
  /** One run, job by job. `between` happens after each job that leaves the run going. */
  const finishRun = async (between: (job: number) => void = () => {}) => {
    clock += dueAfterMs;
    for (let job = 0; job < 200; job++) {
      await go(syncMailbox("c"));
      if ((await go(harness.mailboxes.find()))!.run === null) return;
      between(job);
    }
    throw new Error("the run never finished");
  };
  const read = async () =>
    new Set(await go(harness.adapter.knownMessages(mailbox, [...google.mails.keys()])));
  /** One job after every wait has ended, with this much down. */
  const job = async (down: Outage) => {
    clock += 40 * 60_000;
    Object.assign(outage, { now: down, gmailDown: false });
    await go(syncMailbox("c"));
  };
  /** The message ids whose source has no Extraction. */
  const unread = async () => {
    const { items } = await go(harness.adapter.changes({ limit: 500 }));
    return items.flatMap((change) =>
      change.entries.flatMap((entry) =>
        entry.entity === "source" &&
        entry.after.source.kind === "gmail" &&
        entry.after.extraction === null
          ? [entry.after.source.messageId]
          : [],
      ),
    );
  };
  return { google, listen, finishRun, read, job, unread };
}

propTest(
  "sync: no outage, wherever it starts in a job, leaves a healthy mail unread",
  { maxRuns: 500, timeout: 120_000 },
  property(
    gen.array(
      gen.constantFrom(
        "gemini",
        "gemini",
        "gmail",
        "gmail from the body on",
        "none",
      ) as Gen<Outage>,
      { maxLength: 14 },
    ),
    async (downs, cx) => {
      const { google, listen, job, finishRun, read, unread } = await world(["bank.test"], 2);
      await listen([bank]);
      for (const down of downs) await job(down);
      cx.collect(
        downs.filter((down) => down !== "none").length > 5 ? "past five tries" : "fewer",
      );
      await job("none");
      if (!(await read()).size) await finishRun();
      expect([...(await read())]).toEqual([...google.mails.keys()]);
      expect(await unread()).toEqual([]);
    },
  ).cover("past five tries", 25),
);

propTest(
  "sync: a run closes over no mail that stayed, whichever one mail left the search",
  { maxRuns: 400, timeout: 120_000 },
  property(
    gen.record({
      // One sender is read first. The other joins, so its mail waits among mail already read.
      domains: gen.array(gen.constantFrom("bank.test" as const, "bank.test", "shop.test"), {
        minLength: 2,
        maxLength: 7,
      }),
      pageSize: gen.int({ min: 1, max: 3 }),
      after: gen.int({ min: 0, max: 8 }),
      victim: gen.int({ min: 0, max: 6 }),
    }),
    async ({ domains, pageSize, after, victim }, cx) => {
      const { google, listen, finishRun, read } = await world(domains, pageSize);
      await listen([bank]);
      await finishRun();
      await listen([bank, shop]);
      const gone = `m${victim % domains.length}`;
      let left = false;
      await finishRun((job) => {
        if (job === after) left = google.mails.delete(gone);
      });
      cx.collect(left ? "left during the run" : "stayed");
      cx.collect(domains.length > pageSize ? "pages" : "one page");
      const sources = await read();
      for (const id of google.mails.keys()) expect([id, sources.has(id)]).toEqual([id, true]);
    },
  )
    .cover("left during the run", 25)
    .cover("pages", 50),
);
