// Mailbox runs against a fake Gmail that holds a true mailbox. Mail arrives during runs, moves
// out of spam and is deleted; jobs are killed or left hanging at any call, queue messages are
// lost or repeated, services fail for a while, and the Owner edits senders and disconnects.
import { expect, g, generated, host, test, type Choice } from "@anomaly/tear/mbt";
import { Clock, Duration, Effect, Layer } from "effect";
import { makeStore } from "../core/commit.ts";
import { Mailboxes, type MailboxesShape } from "../core/mailboxes.ts";
import type { ChangeId, Sender } from "../core/model.ts";
import {
  Ai,
  CurrentOwner,
  Fx,
  FxUnavailable,
  Gmail,
  Store,
  type Adapter,
  type Writes,
} from "../core/services.ts";
import {
  fakeGoogle,
  passed,
  type FakeGoogle,
  type FakeMail,
  type GoogleCall,
} from "../ingest/fake-google.ts";
import { geminiAi } from "../ingest/gemini.ts";
import { googleGmail, maxMailBytes, seal, tokensContext } from "../ingest/gmail.ts";
import { senderKey } from "../ingest/senders.ts";
import { maxTries, syncMailbox, type Step } from "../ingest/sync.ts";
import type { MailHarness } from "./testing.ts";

const minute = 60_000;
const day = 24 * 60 * minute;
const start = Date.parse("2026-12-01T00:00:00Z");
const box = "kotak@contoh.test";
const encryptionKey = "BwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwcHBwc";
const forwardedSubject = "Fwd: Struk";

const bank: Sender = { kind: "domain", domain: "bank.test" };
const shop: Sender = { kind: "domain", domain: "shop.test" };
const forwarded: Sender = { kind: "forwarded", subject: forwardedSubject };

/** Mail that fud must read, and mail it must not open. */
type Kind =
  | "bank"
  | "forwarded"
  // Gemini answers 500 to it, always.
  | "poison"
  // Gmail answers 500 to its body, always.
  | "stuck"
  // A job that reads it dies.
  | "killer"
  | "blank"
  | "large"
  | "forged"
  | "namedrop"
  | "fakeForward";

type Truth = {
  readonly kind: Kind;
  /** The sender that admits it, or null when none can. */
  readonly sender: Sender | null;
  /** Since it arrived it has been where a search finds it. */
  steady: boolean;
  /** The step it arrived in. */
  readonly arrived: number;
};

type Outage = "429" | "503" | "500" | "network" | null;
type Outages = { readonly gemini: Outage; readonly gmail: Outage };

type Fault = {
  /** The job's nth call, or its first of a kind: the places a race lives. */
  readonly at: number | GoogleCall["kind"] | "gemini";
  /** `cut` takes Gmail down from that call on, for this job alone. */
  readonly mode: "kill" | "pause" | "cut";
  readonly after: boolean;
};

type Job = {
  readonly connectionId: string;
  /** One state of the services for a whole job, unless a fault cuts Gmail off under it. */
  outages: Outages;
  fault: Fault | null;
  calls: number;
  readonly pace: number;
  /** The senders it read, and when Gmail last answered it about an email. */
  senders: ReadonlyArray<Sender> | null;
  answered: number;
  paused: boolean;
  /** Called when the job hangs or pauses. */
  stopped: () => void;
  resume: () => void;
  done: Promise<void>;
};

type Violation = { readonly invariant: string; readonly detail: string };

type App = {
  readonly harness: MailHarness;
  readonly ownerId: string;
  readonly google: FakeGoogle;
  readonly truth: Map<string, Truth>;
  /** Landed sources by message id: whether each has an Extraction. */
  readonly sources: Map<string, boolean[]>;
  readonly violations: Violation[];
  readonly labels: Set<string>;
  now: number;
  step: number;
  /** Orders a disconnect against the answers jobs get. */
  seq: number;
  mails: number;
  connections: number;
  /** The live connection, or null. */
  connection: string | null;
  consentFrom: number;
  /** The earliest consent of any connection. */
  firstConsent: number;
  readonly disconnectedAt: Map<string, number>;
  queue: string[];
  readonly paused: Job[];
  outages: Outages;
  senders: ReadonlyArray<Sender>;
  readonly everListed: Set<string>;
  lastSettingsChange: ChangeId | null;
  /** The step the running run began in, and what it had synced, by connection. */
  readonly begun: Map<string, number>;
  readonly synced: Map<string, number>;
  /** Mail has left a search during the run. A second one in a run is a known corner. */
  removed: boolean;
  /** A round can draw the end twice. */
  settling: boolean;
  turn: Promise<void>;
};

const violate = (app: App, invariant: string, detail: string) => {
  app.violations.push({ invariant, detail });
};

const text = (id: string, kind: Kind) =>
  kind === "blank"
    ? ""
    : `Pembayaran IDR 25,000.00\nToko Contoh\nKode ${id}\n${kind === "poison" ? "RACUN" : ""}${kind === "killer" ? "MAUT" : ""}`;

function arrive(app: App, kind: Kind, domain: string, age: number, spam: boolean) {
  const id = `m${++app.mails}`;
  const address = `alerts@${domain}`;
  const listed = domain === "bank.test" ? bank : shop;
  const mail: FakeMail = {
    id,
    from: `Bank <${address}>`,
    subject: "Bukti transaksi",
    receivedAt: app.now - age,
    labels: spam ? ["SPAM"] : ["INBOX"],
    authentication: [passed(domain)],
    size: kind === "large" ? maxMailBytes + 1 : 2_000,
    text: text(id, kind),
  };
  let sender: Sender | null = listed;
  if (kind === "forwarded" || kind === "fakeForward") {
    mail.from = `Saya <${box}>`;
    mail.subject = kind === "forwarded" ? forwardedSubject : `Re: ${forwardedSubject}`;
    mail.labels = spam ? ["SENT", "SPAM"] : ["SENT"];
    mail.authentication = [];
    sender = kind === "forwarded" ? forwarded : null;
  } else if (kind === "forged") {
    mail.authentication = [
      `mx.google.com; dkim=fail header.i=@${domain}; dmarc=fail header.from=${domain}`,
      passed(domain),
    ];
    sender = null;
  } else if (kind === "namedrop") {
    mail.from = `"${domain}" <x@stranger.invalid>`;
    mail.authentication = [passed("stranger.invalid")];
    sender = null;
  }
  app.google.mails.set(id, mail);
  app.truth.set(id, { kind, sender, steady: !spam, arrived: app.step });
}

const listedBy = (truth: Truth, senders: ReadonlyArray<Sender>) =>
  truth.sender !== null && senders.some((each) => senderKey(each) === senderKey(truth.sender!));

const visible = (mail: FakeMail) =>
  !mail.labels.includes("SPAM") && !mail.labels.includes("TRASH");

// --- The calls a job makes, each a place to die or to wait

const hop = async (hops: number) => {
  for (let each = 0; each < hops; each++) await null;
};

async function gate(job: Job, side: "before" | "after", kind?: Fault["at"]) {
  if (side === "before") job.calls++;
  await hop(job.pace);
  const { fault } = job;
  if (!fault || (fault.at !== job.calls && fault.at !== kind)) return;
  if (fault.after !== (side === "after")) return;
  if (fault.mode === "cut") {
    job.outages = { ...job.outages, gmail: "500" };
    return;
  }
  if (fault.mode === "kill") {
    job.stopped();
    return new Promise<never>(() => {});
  }
  job.fault = null;
  job.paused = true;
  const resumed = new Promise<void>((resume) => {
    job.resume = resume;
  });
  job.stopped();
  await resumed;
}

/** One database call at a time, in the order asked, so a D1 run replays. */
function lock(app: App) {
  let release = () => {};
  const held = app.turn;
  app.turn = new Promise<void>((done) => {
    release = done;
  });
  return held.then(() => release);
}

const point = <A, E, R>(app: App, job: Job, call: Effect.Effect<A, E, R>) =>
  Effect.promise(() => gate(job, "before")).pipe(
    Effect.andThen(
      Effect.acquireUseRelease(
        Effect.promise(() => lock(app)),
        () => call,
        (release) => Effect.sync(release),
      ),
    ),
    Effect.tap(() => Effect.promise(() => gate(job, "after"))),
  );

/** A write that lands for a connection that is gone breaks "nothing after disconnect". */
function wrote(app: App, connectionId: string, method: string) {
  if (app.connection !== connectionId) violate(app, "nothing-written-after-disconnect", method);
}

function mailboxesFor(app: App, job: Job): MailboxesShape {
  const real = app.harness.mailboxes;
  const at = <A, E, R>(call: Effect.Effect<A, E, R>) => point(app, job, call);
  // What a call saw is noted as it returns, before the job can be held up after it.
  const written = <E, R>(
    method: string,
    call: Effect.Effect<boolean, E, R>,
    then: (landed: boolean) => void = () => {},
  ) =>
    at(
      call.pipe(
        Effect.tap((landed) =>
          Effect.sync(() => {
            if (landed) wrote(app, job.connectionId, method);
            else app.labels.add("a write by a job that lost the mailbox");
            then(landed);
          }),
        ),
      ),
    );
  return {
    find: () => at(real.find()),
    claim: (connectionId) =>
      at(
        real.claim(connectionId).pipe(
          Effect.tap((claim) =>
            Effect.sync(() => {
              if (!claim) return;
              wrote(app, connectionId, "claim");
            }),
          ),
        ),
      ),
    held: (lease) => at(real.held(lease)),
    begin: (lease, plan) =>
      written("begin", real.begin(lease, plan), (landed) => {
        if (!landed) return;
        app.begun.set(lease.connectionId, app.step);
        app.removed = false;
        if (plan.from === app.consentFrom) app.labels.add("a run over the whole window");
      }),
    renewTokens: (lease, sealed) => written("renewTokens", real.renewTokens(lease, sealed)),
    countTry: (lease, id, tries, retryAt) =>
      written("countTry", real.countTry(lease, id, tries, retryAt), (landed) => {
        if (!landed) return;
        // A job that dies on the last try, or hangs past its lease, marks a healthy mail
        // unread by design: "a job Cloudflare kills still counts".
        if (tries > maxTries) job.fault = null;
        if (tries > maxTries) app.labels.add("a last try");
      }),
    refuse: (lease, id, domain) => {
      app.labels.add(domain === null ? "passed over" : "refused by the check");
      return written("refuse", real.refuse(lease, id, domain));
    },
    recorded: (lease) => written("recorded", real.recorded(lease)),
    turnPage: (lease, token, again) => {
      if (again) app.labels.add("a walk again");
      return written("turnPage", real.turnPage(lease, token, again));
    },
    finish: (lease, back) =>
      written(
        "finish",
        Effect.tap(real.finish(lease, back), (landed) =>
          landed ? finished(app, lease.connectionId) : Effect.void,
        ),
      ),
    fail: (lease, error, count) => {
      if (count?.tries === 0) app.labels.add("the service is down");
      return written("fail", real.fail(lease, error, count));
    },
    due: () => at(real.due()),
    awaitingRates: () => at(real.awaitingRates()),
  };
}

/** A window that closed passes no mail that was there all along and was not dealt with. */
const finished = (app: App, connectionId: string) =>
  app.harness.mailboxes.find().pipe(
    Effect.flatMap((mailbox) =>
      Effect.sync(() => {
        if (!mailbox || mailbox.connectionId !== connectionId) return;
        const before = app.synced.get(connectionId) ?? mailbox.consentFrom;
        if (mailbox.syncedThrough < before)
          violate(app, "synced-never-goes-back", `${before} to ${mailbox.syncedThrough}`);
        app.synced.set(connectionId, mailbox.syncedThrough);
        const began = app.begun.get(connectionId) ?? -1;
        for (const [id, truth] of app.truth) {
          const mail = app.google.mails.get(id);
          if (
            mail &&
            truth.steady &&
            truth.arrived < began &&
            visible(mail) &&
            listedBy(truth, mailbox.readSenders) &&
            mail.receivedAt >= mailbox.consentFrom &&
            mail.receivedAt < mailbox.syncedThrough &&
            !app.sources.has(id)
          )
            violate(app, "synced-passes-nothing-undealt", `${id} ${truth.kind}`);
        }
        app.removed = false;
      }),
    ),
  );

function adapterFor(app: App, job: Job): Adapter {
  const real = app.harness.adapter;
  const at = <A, E, R>(call: Effect.Effect<A, E, R>) => point(app, job, call);
  return {
    ...real,
    basis: () =>
      at(real.basis()).pipe(
        Effect.tap((basis) =>
          Effect.sync(() => {
            job.senders ??= basis.settings.senders;
          }),
        ),
      ),
    knownMessages: (mailbox, ids) => at(real.knownMessages(mailbox, ids)),
    nearby: (query) => at(real.nearby(query)),
    sourcesById: (ids) => at(real.sourcesById(ids)),
    load: (request) => at(real.load(request)),
    append: (write) =>
      at(
        real.append(write).pipe(
          Effect.tap((outcome) =>
            Effect.sync(() => {
              if (outcome !== "written") return;
              const connectionId = write.guard.gmailConnectionId;
              if (connectionId !== job.connectionId)
                violate(app, "nothing-written-after-disconnect", "a commit without its guard");
              else wrote(app, connectionId, "commit");
              for (const entry of write.entries) {
                if (entry.entity !== "source" || entry.after.source.kind !== "gmail") continue;
                const { messageId } = entry.after.source;
                const read = entry.after.extraction !== null;
                app.sources.set(messageId, [...(app.sources.get(messageId) ?? []), read]);
                if (!read) app.labels.add(`unread ${app.truth.get(messageId)!.kind}`);
              }
            }),
          ),
        ),
      ),
  };
}

const down = (outage: Exclude<Outage, null>): Response => {
  if (outage === "network") throw new Error("the line is down");
  return new Response(JSON.stringify({ error: { status: "UNAVAILABLE", errors: [] } }), {
    status: Number(outage),
  });
};

/** Whether the disconnect landed before Gmail's last answer to the job. */
const gone = (app: App, job: Job) =>
  (app.disconnectedAt.get(job.connectionId) ?? Infinity) < job.answered;

function googleFor(app: App, job: Job) {
  return async (url: string, init: RequestInit) => {
    const parsed = new URL(url);
    const call = app.google.what(parsed);
    await gate(job, "before", call.kind);
    if (call.kind === "body") {
      const mail = app.google.mails.get(call.id);
      const truth = app.truth.get(call.id)!;
      // What the job knew: the senders it read, and the mail as it is.
      const refused =
        truth.kind === "large" ||
        !listedBy(truth, job.senders ?? []) ||
        (mail !== undefined && mail.receivedAt < app.firstConsent);
      if (refused) violate(app, "no-body-of-refused-mail", `${call.id} ${truth.kind}`);
      if (gone(app, job)) violate(app, "no-body-fetched-after-disconnect", call.id);
    }
    const stuck = call.kind === "body" && app.truth.get(call.id)!.kind === "stuck";
    const response = job.outages.gmail
      ? down(job.outages.gmail)
      : stuck
        ? down("500")
        : app.google.answer(parsed, init);
    await gate(job, "after", call.kind);
    // The job goes on from here, so it could know of anything that happened before.
    if (call.kind === "headers" || call.kind === "body") job.answered = ++app.seq;
    return response;
  };
}

function geminiFor(app: App, job: Job) {
  return async (_url: string, init: RequestInit) => {
    await gate(job, "before", "gemini");
    const request = JSON.parse(String(init.body)) as {
      contents: [{ parts: [{ text: string }] }];
    };
    const prompt = request.contents[0].parts[0].text;
    const id = /Kode (m\d+)/.exec(prompt)?.[1];
    if (id !== undefined && gone(app, job))
      violate(app, "no-mail-to-gemini-after-disconnect", id);
    if (prompt.includes("MAUT")) {
      app.labels.add("a mail that kills its job");
      job.stopped();
      return new Promise<never>(() => {});
    }
    const item = {
      amountText: "IDR 25,000.00",
      direction: "out",
      parties: [{ text: "Toko Contoh", role: "payee" }],
      bankTransfer: false,
      categorySure: false,
    };
    const response = job.outages.gemini
      ? down(job.outages.gemini)
      : prompt.includes("RACUN")
        ? down("500")
        : new Response(
            JSON.stringify({
              candidates: [
                {
                  finishReason: "STOP",
                  content: { parts: [{ text: JSON.stringify({ items: id ? [item] : [] }) }] },
                },
              ],
            }),
          );
    await gate(job, "after", "gemini");
    return response;
  };
}

const worldClock = (app: App): Clock.Clock => {
  const nanos = () => BigInt(app.now) * 1_000_000n;
  return {
    currentTimeMillisUnsafe: () => app.now,
    currentTimeMillis: Effect.sync(() => app.now),
    currentTimeNanosUnsafe: nanos,
    currentTimeNanos: Effect.sync(nanos),
    monotonicTimeNanosUnsafe: nanos,
    monotonicTimeNanos: Effect.sync(nanos),
    // No timeout fires: a hung call is what a killed job looks like.
    sleep: (_duration: Duration.Duration) => Effect.never,
  };
};

const as = <A, E>(app: App, effect: Effect.Effect<A, E, CurrentOwner>): Promise<A> =>
  Effect.runPromise(
    effect.pipe(
      Effect.provideService(CurrentOwner, { id: app.ownerId }),
      Effect.provideService(Clock.Clock, worldClock(app)),
    ),
  );

function servicesFor(app: App, job: Job) {
  return Layer.mergeAll(
    Layer.succeed(Store, makeStore(adapterFor(app, job))),
    Layer.succeed(Mailboxes, mailboxesFor(app, job)),
    Layer.succeed(
      Gmail,
      googleGmail({
        fetch: googleFor(app, job),
        clientId: "client",
        clientSecret: "secret",
        encryptionKey,
      }),
    ),
    Layer.succeed(Ai, geminiAi({ fetch: geminiFor(app, job), apiKey: "key" })),
    Layer.succeed(Fx, {
      rate: () => Effect.fail(new FxUnavailable({ reason: "network", httpStatus: null })),
    }),
  );
}

/** Lets a job go until it ends, dies or pauses. A killed job never resolves. */
async function until(app: App, job: Job, go: () => void) {
  const stopped = new Promise<"stopped">((resolve) => {
    job.stopped = () => resolve("stopped");
  });
  const mode = () => job.fault?.mode;
  go();
  const ended = await Promise.race([job.done.then(() => "ended" as const), stopped]);
  if (ended === "ended") return;
  if (mode() === "kill") app.labels.add("a killed job");
  if (job.paused) {
    app.paused.push(job);
    app.labels.add("a paused job");
  }
}

async function deliver(app: App, connectionId: string, fault: Fault | null, pace: number) {
  const job: Job = {
    connectionId,
    outages: app.outages,
    fault,
    calls: 0,
    pace,
    senders: null,
    answered: -1,
    paused: false,
    stopped: () => {},
    resume: () => {},
    done: Promise.resolve(),
  };
  return until(app, job, () => {
    job.done = as(
      app,
      syncMailbox(connectionId).pipe(Effect.provide(servicesFor(app, job))),
    ).then(
      (step: Step) => {
        if (step.again) app.queue.push(connectionId);
      },
      (error: unknown) => violate(app, "a-job-ends-clean", String(error)),
    );
  });
}

const resume = (app: App, job: Job) =>
  until(app, job, () => {
    job.paused = false;
    job.resume();
  });

async function cron(app: App) {
  const due = await as(app, app.harness.mailboxes.due());
  for (const each of due) if (each.ownerId === app.ownerId) app.queue.push(each.connectionId);
}

/** Changes the connection between two database calls, and records it as it lands. */
async function between(app: App, change: () => void | Promise<void>, then: () => void) {
  const release = await lock(app);
  try {
    await change();
    then();
  } finally {
    release();
  }
}

async function connect(app: App) {
  const connectionId = `${app.ownerId}:c${++app.connections}`;
  const consentFrom = app.now - day;
  const tokens = { accessToken: "", refreshToken: `refresh-${connectionId}`, expiresAt: 0 };
  const sealed = await seal(
    encryptionKey,
    JSON.stringify(tokens),
    tokensContext(app.ownerId, connectionId),
  );
  await between(
    app,
    () =>
      app.harness.connectMailbox(app.ownerId, {
        connectionId,
        emailAddress: box,
        consentFrom,
        tokens: sealed,
      }),
    () => {
      if (app.connection !== null) app.disconnectedAt.set(app.connection, ++app.seq);
      app.connection = connectionId;
      app.consentFrom = consentFrom;
      app.firstConsent = Math.min(app.firstConsent, consentFrom);
    },
  );
}

/**
 * The outages end and nothing dies any more. After enough cron ticks every admitted mail in the
 * window has its one source and the run is finished.
 */
async function settle(app: App) {
  app.outages = { gemini: null, gmail: null };
  for (const job of app.paused.splice(0)) await resume(app, job);
  const began = app.now;
  const find = () => as(app, app.harness.mailboxes.find());
  // A run that reads the same mail forever is caught here, not by a timeout.
  let budget = 600;
  for (let passedDay = 0; passedDay < 3; passedDay++) {
    app.now += day;
    for (let tick = 0; ; tick++) {
      await cron(app);
      for (; app.queue.length && budget > 0; budget--)
        await deliver(app, app.queue.shift()!, null, 0);
      const mailbox = await find();
      if (!mailbox || mailbox.lastError === "reconnect") break;
      if (mailbox.run === null && budget > 0) break;
      if (tick === 150 || budget === 0) {
        violate(app, "the-run-finishes", `stuck on ${mailbox.current?.id ?? "a page"}`);
        return;
      }
      app.now += 35 * minute;
    }
  }
  const mailbox = await find();
  if (!mailbox || mailbox.lastError === "reconnect") return;
  app.labels.add("settled connected");
  if (mailbox.syncedThrough < began + 2 * day)
    violate(app, "the-run-finishes", `synced ${mailbox.syncedThrough - began} after the outages`);
  for (const [id, truth] of app.truth) {
    const mail = app.google.mails.get(id);
    const owed =
      mail &&
      visible(mail) &&
      listedBy(truth, app.senders) &&
      mail.receivedAt >= mailbox.consentFrom &&
      mail.receivedAt < mailbox.syncedThrough;
    if (owed && !app.sources.has(id))
      violate(app, "admitted-mail-has-one-source", `${id} ${truth.kind} has none`);
  }
}

/** True of the sources at any time. */
function judge(app: App) {
  for (const [id, reads] of app.sources) {
    const truth = app.truth.get(id)!;
    const mail = app.google.mails.get(id);
    if (reads.length > 1) violate(app, "admitted-mail-has-one-source", `${id} has ${reads.length}`);
    if (
      truth.sender === null ||
      !app.everListed.has(senderKey(truth.sender)) ||
      (mail && mail.receivedAt < app.firstConsent)
    )
      violate(app, "no-source-of-refused-mail", `${id} ${truth.kind}`);
    const healthy = truth.kind === "bank" || truth.kind === "forwarded";
    if (healthy && reads.includes(false)) violate(app, "healthy-mail-is-read", id);
  }
}

// --- Actions

type Act =
  | { op: "deliver"; pick: number; fault: Fault | null; pace: number }
  | { op: "resume"; pick: number }
  | { op: "cron" }
  /** Ticks far enough apart that every wait ends, with each queued job run. */
  | { op: "hours"; ticks: number; cut: boolean }
  | { op: "drop" | "repeat"; pick: number }
  | { op: "wait"; minutes: number }
  | { op: "arrive"; kind: Kind; domain: string; age: number; spam: boolean }
  | { op: "rescue" | "remove"; pick: number; how: "TRASH" | "delete" }
  | { op: "pages"; size: number; expire: boolean }
  | { op: "outage"; gemini: Outage; gmail: Outage }
  | { op: "senders"; senders: number }
  | { op: "undo" | "revoke" | "disconnect" | "reconnect" }
  | { op: "settle" };

const senderLists: ReadonlyArray<ReadonlyArray<Sender>> = [
  [bank, forwarded],
  [bank, shop, forwarded],
  [shop],
  [forwarded],
  [],
];

/** Newest first, as a search lists them: a low pick takes from an early page. */
const removable = (app: App) =>
  [...app.google.mails.values()]
    .filter(visible)
    .sort((a, b) => b.receivedAt - a.receivedAt)
    .map(({ id }) => id);
const rescuable = (app: App) =>
  [...app.google.mails.values()]
    .filter((mail) => mail.labels.includes("SPAM") && mail.receivedAt >= app.now - 4 * day)
    .map(({ id }) => id);

/** An edit by the Owner. One that another edit beat is not made. */
const edit = (app: App, write: (store: Writes) => ReturnType<Writes["commit"]>) =>
  between(
    app,
    async () => {
      const store = makeStore(app.harness.adapter);
      const change = await as(app, write(store).pipe(Effect.catchTag("Conflict", () => Effect.succeed(null))));
      if (change !== null) app.lastSettingsChange = change;
      app.senders = (await as(app, app.harness.adapter.settings())).senders;
    },
    () => {},
  );

async function perform(app: App, action: Act) {
  // Nothing happens beside the end: it says what holds once the world is quiet.
  if (app.settling) return;
  app.step++;
  switch (action.op) {
    case "deliver": {
      if (!app.queue.length) return;
      const [connectionId] = app.queue.splice(action.pick % app.queue.length, 1);
      return deliver(app, connectionId!, action.fault, action.pace);
    }
    case "resume": {
      if (!app.paused.length) return;
      const [job] = app.paused.splice(action.pick % app.paused.length, 1);
      return resume(app, job!);
    }
    case "cron":
      return cron(app);
    case "hours":
      for (let tick = 0; tick < action.ticks; tick++) {
        app.now += 35 * minute;
        await cron(app);
        const fault: Fault | null = action.cut ? { at: "body", mode: "cut", after: false } : null;
        for (let jobs = 0; app.queue.length && jobs < 20; jobs++)
          await deliver(app, app.queue.shift()!, fault && { ...fault }, 0);
      }
      return;
    case "drop":
      if (app.queue.length) app.queue.splice(action.pick % app.queue.length, 1);
      return;
    case "repeat":
      if (app.queue.length) void app.queue.push(app.queue[action.pick % app.queue.length]!);
      return;
    case "wait":
      app.now += action.minutes * minute;
      return;
    case "arrive":
      return arrive(app, action.kind, action.domain, action.age, action.spam);
    case "rescue": {
      const ids = rescuable(app);
      if (!ids.length) return;
      const mail = app.google.mails.get(ids[action.pick % ids.length]!)!;
      mail.labels = mail.labels.filter((label) => label !== "SPAM");
      app.labels.add("rescued from spam");
      return;
    }
    case "remove": {
      const ids = removable(app);
      if (!ids.length || app.removed) return;
      app.removed = true;
      const id = ids[action.pick % ids.length]!;
      app.truth.get(id)!.steady = false;
      if (action.how === "delete") app.google.mails.delete(id);
      else app.google.mails.get(id)!.labels.push("TRASH");
      app.labels.add("mail removed");
      return;
    }
    case "pages":
      app.google.state.pageSize = action.size;
      if (action.expire) app.google.state.tokenEpoch++;
      return;
    case "outage":
      app.outages = { gemini: action.gemini, gmail: action.gmail };
      return;
    case "senders": {
      const senders = senderLists[action.senders]!;
      for (const each of senders) app.everListed.add(senderKey(each));
      return edit(app, (store) =>
        store.commit({ kind: "owner" }, [{ op: "set", entity: "settings", set: { senders } }]),
      );
    }
    case "undo": {
      const change = app.lastSettingsChange;
      if (change === null) return;
      app.labels.add("senders undone");
      return edit(app, (store) => store.undo({ kind: "owner" }, change));
    }
    case "revoke":
      if (app.connection === null) return;
      app.google.state.revoked.add(`refresh-${app.connection}`);
      app.google.state.accessTokens.clear();
      app.labels.add("refused sign-in");
      return;
    case "disconnect":
      if (app.connection === null) return;
      if (app.paused.length) app.labels.add("disconnect with a job in flight");
      return between(
        app,
        () => app.harness.disconnectGmail(app.ownerId),
        () => {
          if (app.connection !== null) app.disconnectedAt.set(app.connection, ++app.seq);
          app.connection = null;
        },
      );
    case "reconnect":
      return connect(app);
    case "settle":
      if (app.settling) return;
      app.settling = true;
      return settle(app);
  }
}

type Snapshot = {
  violations: Violation[];
  labels: string[];
  queued: number;
  paused: number;
  rescuable: number;
  removable: number;
  connected: boolean;
};

const invariants = [
  "a-job-ends-clean",
  "admitted-mail-has-one-source",
  "no-source-of-refused-mail",
  "no-body-of-refused-mail",
  "no-body-fetched-after-disconnect",
  "healthy-mail-is-read",
  "nothing-written-after-disconnect",
  "no-mail-to-gemini-after-disconnect",
  "synced-passes-nothing-undealt",
  "synced-never-goes-back",
  "the-run-finishes",
];

type State = { settled: boolean };

const maxSteps = 40;
let trials = 0;

export function syncModel(name: string, open: () => Promise<MailHarness>) {
  const world = host<App, Act, null, Snapshot>({
    open: async () => {
      const harness = await open();
      const app: App = {
        harness,
        ownerId: `sync-${++trials}-${name}`,
        google: fakeGoogle(box),
        truth: new Map(),
        sources: new Map(),
        violations: [],
        labels: new Set(),
        now: start,
        step: 0,
        seq: 0,
        mails: 0,
        connections: 0,
        connection: null,
        consentFrom: start,
        firstConsent: start,
        disconnectedAt: new Map(),
        queue: [],
        paused: [],
        outages: { gemini: null, gmail: null },
        senders: senderLists[0]!,
        everListed: new Set(senderLists[0]!.map(senderKey)),
        lastSettingsChange: null,
        begun: new Map(),
        synced: new Map(),
        removed: false,
        settling: false,
        turn: Promise.resolve(),
      };
      app.google.state.pageSize = 2;
      await connect(app);
      await as(
        app,
        makeStore(harness.adapter).commit({ kind: "owner" }, [
          { op: "set", entity: "settings", set: { senders: app.senders } },
        ]),
      );
      arrive(app, "bank", "bank.test", 2 * day, false);
      // Old mail behind newer: in spam, and from a sender not yet listed.
      arrive(app, "bank", "bank.test", 5 * 60 * minute, true);
      arrive(app, "bank", "shop.test", 4 * 60 * minute, false);
      arrive(app, "bank", "bank.test", 60 * minute, false);
      arrive(app, "forwarded", "bank.test", 30 * minute, false);
      arrive(app, "forged", "bank.test", 20 * minute, false);
      return app;
    },
    act: async (app, action) => {
      await perform(app, action);
      return null;
    },
    observe: (app) => {
      judge(app);
      return {
        violations: app.violations,
        labels: [...app.labels],
        queued: app.queue.length,
        paused: app.paused.length,
        rescuable: rescuable(app).length,
        removable: app.removed ? 0 : removable(app).length,
        connected: app.connection !== null,
      };
    },
  });

  return test<Act, State, { world: typeof world }>({
    id: name,
    maxSteps,
    concurrency: 2,
    hosts: { world },
    state: () => ({ settled: false }),
    cover: {
      "a walk again": 30,
      "a run over the whole window": 80,
      "a killed job": 20,
      "a paused job": 20,
      "a write by a job that lost the mailbox": 3,
      "a last try": 3,
      "the service is down": 2,
      "unread poison": 1,
      "unread large": 5,
      "unread blank": 5,
      "refused by the check": 30,
      "passed over": 10,
      "rescued from spam": 5,
      "mail removed": 30,
      "senders undone": 5,
      "disconnect with a job in flight": 1,
      "settled connected": 50,
    },

    choices(w): Choice<Act>[] {
      const seen = w.snapshots.world;
      if (w.state.settled) return [];
      const settleNow = generated<Act>("settle", g.object({ op: g.constant("settle" as const) }), 3);
      if (w.step >= maxSteps - 1) return [settleNow];
      const pick = g.int(0, 7);
      const fault = g.element<Fault | null>([
        ...Array<null>(10).fill(null),
        ...[1, 2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14].flatMap((at): Fault[] => [
          { at, mode: "kill", after: at % 2 === 0 },
          { at, mode: "pause", after: at % 2 === 1 },
        ]),
        ...(["list", "headers", "body", "gemini"] as const).flatMap((at): Fault[] => [
          { at, mode: "pause", after: false },
          { at, mode: "pause", after: true },
        ]),
        ...Array<Fault>(4).fill({ at: "body", mode: "cut", after: false }),
      ]);
      const choices: Choice<Act>[] = [
        settleNow,
        generated<Act>("cron", g.object({ op: g.constant("cron" as const) }), 18),
        generated<Act>(
          "hours",
          g.object({
            op: g.constant("hours" as const),
            ticks: g.int(2, 8),
            cut: g.element([false, false, false, true]),
          }),
          5,
        ),
        generated<Act>(
          "wait",
          g.object({
            op: g.constant("wait" as const),
            minutes: g.element([1, 6, 11, 11, 40, 40, 24 * 60]),
          }),
          15,
        ),
        generated<Act>(
          "arrive",
          g.object({
            op: g.constant("arrive" as const),
            kind: g.element<Kind>([
              "bank",
              "bank",
              "bank",
              "forwarded",
              "poison",
              "stuck",
              "killer",
              "blank",
              "large",
              "forged",
              "namedrop",
              "fakeForward",
            ]),
            domain: g.element(["bank.test", "bank.test", "bank.test", "shop.test"]),
            age: g.element([0, 0, minute, 9 * minute]),
            spam: g.element([false, false, false, false, true]),
          }),
          18,
        ),
        generated<Act>(
          "pages",
          g.object({
            op: g.constant("pages" as const),
            size: g.element([1, 2, 2, 3, 100]),
            expire: g.element([false, true]),
          }),
          3,
        ),
        generated<Act>(
          "outage",
          g.object({
            op: g.constant("outage" as const),
            gemini: g.element<Outage>([null, null, "429", "503", "500", "network"]),
            gmail: g.element<Outage>([null, null, null, "429", "500", "network"]),
          }),
          9,
        ),
        generated<Act>(
          "senders",
          g.object({ op: g.constant("senders" as const), senders: g.int(0, 4) }),
          6,
        ),
        generated<Act>("undo", g.object({ op: g.constant("undo" as const) }), 3),
      ];
      const only = (op: "revoke" | "disconnect" | "reconnect", weight: number) =>
        generated<Act>(op, g.object({ op: g.constant(op) }), weight);
      if (seen.connected) choices.push(only("disconnect", 1), only("revoke", 1));
      choices.push(only("reconnect", seen.connected ? 1 : 9));
      if (seen.queued) {
        const run = generated<Act>(
          "deliver",
          g.object({
            op: g.constant("deliver" as const),
            pick,
            fault,
            pace: g.int(0, 3),
          }),
          72,
        );
        choices.push(
          run,
          generated<Act>("drop", g.object({ op: g.constant("drop" as const), pick }), 3),
          generated<Act>("repeat", g.object({ op: g.constant("repeat" as const), pick }), 6),
        );
      }
      if (seen.paused)
        choices.push(
          generated<Act>("resume", g.object({ op: g.constant("resume" as const), pick }), 15),
        );
      if (seen.rescuable)
        choices.push(
          generated<Act>(
            "rescue",
            g.object({ op: g.constant("rescue" as const), pick, how: g.constant("TRASH" as const) }),
            9,
          ),
        );
      if (seen.removable)
        choices.push(
          generated<Act>(
            "remove",
            g.object({
              op: g.constant("remove" as const),
              pick: g.element([0, 0, 0, 1, 1, 2, 3, 5]),
              how: g.element(["TRASH" as const, "delete" as const]),
            }),
            12,
          ),
        );
      return choices;
    },

    act(w, action) {
      if (action.op === "settle") w.state.settled = true;
      w.hosts.world.send(action);
    },

    check(w) {
      const seen = w.snapshots.world;
      for (const invariant of invariants)
        expect(
          seen.violations.filter((each) => each.invariant === invariant).map((each) => each.detail),
          invariant,
        ).toEqual([]);
      for (const label of seen.labels) w.collect(label);
    },
  });
}
