// One job of a mailbox run: at most one email. The mailbox row and mailSkips hold the
// progress, so a lost, repeated or killed job costs time and nothing else. See
// docs/v2-architecture.md, "Mailbox runs".
import { Cause, Clock, Data, Effect } from "effect";
import { GuardFailed } from "../core/commit.ts";
import {
  Mailboxes,
  retryWaits,
  type Claim,
  type Failure,
  type Lease,
  type Mailbox,
  type Run,
  type RunPlan,
  type SetAside,
} from "../core/mailboxes.ts";
import type { Category, Sender } from "../core/model.ts";
import { AiUnreadable, Gmail, Store } from "../core/services.ts";
import { extract } from "./extract.ts";
import { maxMailBytes } from "./gmail.ts";
import type { GmailSource, Reading } from "./plan.ts";
import { record } from "./record.ts";
import { admit, searchQuery, senderKey } from "./senders.ts";

const minute = 60_000;
const day = 24 * 60 * minute;

/** A run reads this far behind the last one, for mail Gmail indexed late. */
export const overlapMs = 10 * minute;
/** Once a day a run reads this much further back, for mail rescued from spam. */
export const lookBackMs = 7 * day;

/** The wait after each failed try, an hour in all. */
const waits = [1, 3, 8, 16, 32].map((minutes) => minutes * minute);
export const maxTries = waits.length;

export type Step = {
  /** Whether to queue the next job now. Cron finds what is left. */
  readonly again: boolean;
  /** The tag of what went wrong. It carries no mail and no address. */
  readonly failed: string | null;
};

const rest: Step = { again: false, failed: null };
/** A write that did not land means another job has the mailbox, or none does. */
const next = (written: boolean): Step => ({ again: written, failed: null });

const tagOf = (cause: Cause.Cause<unknown>): string => {
  const thrown = Cause.squash(cause) as { _tag?: unknown } | null;
  return typeof thrown?._tag === "string" ? thrown._tag : "Defect";
};

/** The window a new run covers. It reaches the consent date for a sender not yet read. */
export function planRun(
  mailbox: Mailbox,
  senders: ReadonlyArray<Sender>,
  now: number,
): Omit<RunPlan, "id"> {
  const { consentFrom, syncedThrough } = mailbox;
  const read = new Set(mailbox.readSenders.map(senderKey));
  const behind = now - mailbox.lookedBackAt >= day ? lookBackMs : 0;
  const from = senders.some((sender) => !read.has(senderKey(sender)))
    ? consentFrom
    : Math.max(consentFrom, syncedThrough - overlapMs - behind);
  return { from, through: now, senders };
}

export const lookedBack = (run: RunPlan, { consentFrom, syncedThrough }: Mailbox) =>
  run.from <= Math.max(consentFrom, syncedThrough - overlapMs - lookBackMs);

/** What failed, and at which part of reading an email. */
class Stopped extends Data.TaggedError("Stopped")<{
  readonly stage: Exclude<Failure, "killed">;
  readonly tag: string;
}> {}

const at =
  (stage: Stopped["stage"]) =>
  <A, E, R>(effect: Effect.Effect<A, E, R>) =>
    effect.pipe(
      Effect.catchCause((cause) => Effect.fail(new Stopped({ stage, tag: tagOf(cause) }))),
    );

/**
 * Signs in, and gives a call a token. Google can drop one before its time, so a stored one it
 * refuses is renewed at once. A new one it refuses is for the next job to renew: only a
 * refused renewal or scope asks the Owner.
 */
const signIn = (lease: Lease, sealed: string) =>
  Effect.gen(function* () {
    const gmail = yield* Gmail;
    const mailboxes = yield* Mailboxes;
    const authorize = (stored: string, stale?: string) =>
      Effect.gen(function* () {
        const access = yield* gmail.authorize(stored, lease.connectionId, stale);
        if (access.sealed !== null && !(yield* mailboxes.renewTokens(lease, access.sealed)))
          return yield* new GuardFailed();
        return access;
      });
    let access = yield* authorize(sealed);
    return <A, E extends { readonly _tag: string }>(
      call: (token: string) => Effect.Effect<A, E>,
    ) =>
      Effect.suspend(() => call(access.token)).pipe(
        Effect.catch((error) =>
          error._tag !== "GmailTokenRefused" || access.sealed !== null
            ? Effect.fail(error)
            : authorize(sealed, access.token).pipe(
                Effect.tap((renewed) => Effect.sync(() => (access = renewed))),
                Effect.flatMap((renewed) => call(renewed.token)),
              ),
        ),
      );
  });

type Session = Effect.Success<ReturnType<typeof signIn>>;

type Read =
  /** It has its source. */
  | { readonly kind: "recorded" }
  /** Gone from Gmail, or no sender's. */
  | { readonly kind: "gone" }
  | { readonly kind: "refused"; readonly domain: string }
  /** Another job has the mailbox, or none does. */
  | { readonly kind: "lost" };

const gone: Read = { kind: "gone" };

/** Reads one email as far as it goes. It writes the source and nothing about the run. */
const readOne = (
  { lease, mailbox }: Claim,
  session: Session,
  run: Run,
  from: number,
  id: string,
  categories: ReadonlyArray<Category>,
) =>
  Effect.gen(function* () {
    const gmail = yield* Gmail;
    const mailboxes = yield* Mailboxes;
    const head = yield* session((token) => gmail.headers(token, id)).pipe(at("headers"));
    const verdict = admit(run.senders, head, {
      mailbox: mailbox.emailAddress,
      from,
      through: run.through,
    });
    if (verdict.kind === "refused")
      return verdict.failed === null
        ? gone
        : ({ kind: "refused", domain: verdict.failed } satisfies Read);

    const source: GmailSource = {
      kind: "gmail",
      mailbox: mailbox.emailAddress,
      messageId: id,
      from: verdict.from,
      subject: verdict.subject,
      receivedAt: head.receivedAt,
    };
    const keep = (reading: Reading) => {
      const ids = { source: crypto.randomUUID(), transaction: () => crypto.randomUUID() };
      return record({ source, reading, ids }, lease.connectionId).pipe(
        Effect.as({ kind: "recorded" } satisfies Read),
        at("store"),
      );
    };
    if (head.size > maxMailBytes) return yield* keep(new AiUnreadable({ reason: "badInput" }));

    // Disconnect may have landed: nothing more is fetched for a mailbox that is gone.
    const lost: Read = { kind: "lost" };
    if (!(yield* mailboxes.held(lease).pipe(at("store")))) return lost;
    const body = yield* session((token) => gmail.body(token, id)).pipe(at("body"));
    if (!(yield* mailboxes.held(lease).pipe(at("store")))) return lost;
    const reading = yield* extract(
      { from: source.from, subject: source.subject, receivedAt: source.receivedAt, ...body },
      categories,
    ).pipe(
      Effect.catchTag("AiUnreadable", (error) => Effect.succeed(error)),
      at("model"),
    );
    return yield* keep(reading);
  }).pipe(
    Effect.catchTag("Stopped", (stopped) =>
      stopped.tag === "MailGone" ? Effect.succeed(gone) : Effect.fail(stopped),
    ),
  );

/** Failures that are not the email's doing, so none counts against it. */
const notTheEmail = new Set(["Conflict", "GmailReconnect", "GmailTokenRefused"]);

const give = (lease: Lease, tag: string, count?: { tries: number; retryAt: number }) =>
  Effect.gen(function* () {
    const mailboxes = yield* Mailboxes;
    // A refused guard: the mailbox is disconnected, and there is no one to ask.
    if (tag === "GuardFailed") return rest;
    const error = tag === "Conflict" ? null : tag === "GmailReconnect" ? "reconnect" : "temporary";
    yield* mailboxes.fail(lease, error, count);
    return { again: false, failed: tag } satisfies Step;
  });

/** The next email of the walk. */
const walkOne = (
  claim: Claim,
  session: Session,
  run: Run,
  id: string,
  categories: ReadonlyArray<Category>,
) =>
  Effect.gen(function* () {
    const { lease, mailbox } = claim;
    const mailboxes = yield* Mailboxes;
    const tries = mailbox.current?.id === id ? mailbox.current.tries : 0;
    // Its last try died without a word.
    if (tries > maxTries) return next(yield* mailboxes.setAside(lease, id, "killed"));
    // Counted before anything is fetched, so a killed job counts too.
    const now = yield* Clock.currentTimeMillis;
    const wait = waits[Math.min(tries, waits.length - 1)]!;
    if (!(yield* mailboxes.countTry(lease, id, tries + 1, now + wait))) return rest;

    return yield* readOne(claim, session, run, run.from, id, categories).pipe(
      Effect.flatMap((read) => {
        switch (read.kind) {
          case "recorded":
            return Effect.map(mailboxes.recorded(lease), next);
          case "gone":
            return Effect.map(mailboxes.pass(lease, id), next);
          case "refused":
            return Effect.map(mailboxes.refuse(lease, id, read.domain), next);
          case "lost":
            return Effect.succeed(rest);
        }
      }),
      Effect.catchTag("Stopped", ({ stage, tag }) => {
        if (notTheEmail.has(tag) || tag === "GuardFailed")
          return give(lease, tag, { tries, retryAt: 0 });
        if (tries < maxTries) return give(lease, tag);
        return Effect.map(mailboxes.setAside(lease, id, stage), (written) => ({
          again: written,
          failed: tag,
        }));
      }),
    );
  });

/** One more try at a set-aside email, one for each run that finds it due. */
const retryOne = (
  claim: Claim,
  session: Session,
  run: Run,
  due: Pick<SetAside, "messageId" | "tries" | "nextTryAt">,
  categories: ReadonlyArray<Category>,
) =>
  Effect.gen(function* () {
    const { lease, mailbox } = claim;
    const mailboxes = yield* Mailboxes;
    const { messageId } = due;
    const tries = due.tries + 1;
    const wait = retryWaits[tries];
    const now = yield* Clock.currentTimeMillis;
    const later = wait === undefined ? null : now + wait;
    if (!(yield* mailboxes.reschedule(lease, messageId, tries, later))) return rest;

    // Its window has closed, so only consent bounds it.
    const from = mailbox.consentFrom;
    return yield* readOne(claim, session, run, from, messageId, categories).pipe(
      Effect.flatMap((read) => {
        switch (read.kind) {
          case "recorded":
          case "gone":
            return Effect.map(mailboxes.forget(lease, messageId), next);
          case "refused":
            return Effect.map(mailboxes.refuse(lease, messageId, read.domain), next);
          case "lost":
            return Effect.succeed(rest);
        }
      }),
      Effect.catchTag("Stopped", ({ stage, tag }) => {
        if (tag === "GuardFailed") return Effect.succeed(rest);
        if (notTheEmail.has(tag))
          return mailboxes
            .reschedule(lease, messageId, due.tries, due.nextTryAt)
            .pipe(Effect.andThen(give(lease, tag)));
        // Cron takes the next one, so an outage cannot spend every turn that is due in seconds.
        return Effect.as(mailboxes.setAside(lease, messageId, stage), { again: false, failed: tag });
      }),
    );
  });

const step = (claim: Claim) =>
  Effect.gen(function* () {
    const { lease, mailbox } = claim;
    const store = yield* Store;
    const mailboxes = yield* Mailboxes;
    const gmail = yield* Gmail;
    const { settings, categories } = yield* store.basis();
    const listed = new Set(settings.senders.map(senderKey));

    let run = mailbox.run;
    // A removed sender's mail is no longer to be opened, so its run starts over without it.
    if (!run || !run.senders.every((sender) => listed.has(senderKey(sender)))) {
      const now = yield* Clock.currentTimeMillis;
      const plan = { id: crypto.randomUUID(), ...planRun(mailbox, settings.senders, now) };
      if (!(yield* mailboxes.begin(lease, plan))) return rest;
      run = { ...plan, pageToken: null, pass: 1, found: false };
    }
    const finish = Effect.as(mailboxes.finish(lease, lookedBack(run, mailbox)), rest);
    const query = searchQuery(run.senders, mailbox.emailAddress, run);
    if (query === null) return yield* finish;

    const session = yield* signIn(lease, mailbox.tokens);
    const { pageToken } = run;
    const page = yield* session((token) => gmail.list(token, query, pageToken));
    const dealt = new Set(
      page.ids.length ? yield* mailboxes.dealt(lease, mailbox.emailAddress, page.ids) : [],
    );
    const id = page.ids.find((each) => !dealt.has(each));
    if (id !== undefined) return yield* walkOne(claim, session, run, id, categories);

    if (page.next !== null) return next(yield* mailboxes.turnPage(lease, page.next));
    // Mail that leaves the search shifts the pages under a walk and can slide past it. So a
    // walk over several pages is done again, until one that is not the first finds nothing.
    if (pageToken !== null && (run.found || run.pass < 2))
      return next(yield* mailboxes.turnPage(lease, null, true));
    const due = yield* mailboxes.dueRetry(lease, run.through);
    if (due) return yield* retryOne(claim, session, run, due, categories);
    return yield* finish;
  });

/** One job for one mailbox. The Owner is in context. */
export const syncMailbox = (connectionId: string) =>
  Effect.gen(function* () {
    const mailboxes = yield* Mailboxes;
    const claim = yield* mailboxes.claim(connectionId);
    if (!claim) return rest;
    const { lease } = claim;
    return yield* step(claim).pipe(
      Effect.catchTag("GmailPageExpired", (error) =>
        Effect.as(mailboxes.turnPage(lease, null), { again: false, failed: error._tag }),
      ),
      Effect.catchCause((cause) => give(lease, tagOf(cause))),
    );
  });
