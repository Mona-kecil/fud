// One job of a mailbox run: at most one email. The mailbox row holds the progress, so a lost,
// repeated or killed job costs time and nothing else. See docs/v2-architecture.md,
// "Mailbox runs".
import { Cause, Clock, Effect, Exit, Result } from "effect";
import { Mailboxes, type Claim, type Mailbox, type Run, type RunPlan } from "../core/mailboxes.ts";
import type { Category, Sender } from "../core/model.ts";
import { AiUnreadable, Gmail, Store } from "../core/services.ts";
import { extract, type Email } from "./extract.ts";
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

/** An email no model has reason to refuse. */
const probe = (receivedAt: number): Email => ({
  from: "probe@fud.invalid",
  subject: "Bukti transaksi",
  receivedAt,
  text: "Pembayaran Rp 10.000 ke Toko Contoh",
});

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

const readMail = (
  { lease, mailbox }: Claim,
  run: Run,
  token: string,
  id: string,
  categories: ReadonlyArray<Category>,
) =>
  Effect.gen(function* () {
    const gmail = yield* Gmail;
    const mailboxes = yield* Mailboxes;
    const passOver = (failedCheck: string | null) =>
      Effect.map(mailboxes.refuse(lease, id, failedCheck), next);

    const head = yield* gmail
      .headers(token, id)
      .pipe(Effect.catchTag("MailGone", () => Effect.succeed(null)));
    if (!head) return yield* passOver(null);
    const verdict = admit(run.senders, head, {
      mailbox: mailbox.emailAddress,
      from: run.from,
      through: run.through,
    });
    if (verdict.kind === "refused") return yield* passOver(verdict.failed);

    const source: GmailSource = {
      kind: "gmail",
      mailbox: mailbox.emailAddress,
      messageId: id,
      from: verdict.from,
      subject: verdict.subject,
      receivedAt: head.receivedAt,
    };
    const keep = (reading: Reading) =>
      Effect.gen(function* () {
        const ids = { source: crypto.randomUUID(), transaction: () => crypto.randomUUID() };
        yield* record({ source, reading, ids }, lease.connectionId);
        return next(yield* mailboxes.recorded(lease));
      });
    const unread = keep(new AiUnreadable({ reason: "badInput" }));
    if (head.size > maxMailBytes) return yield* unread;

    const tries = mailbox.current?.id === id ? mailbox.current.tries : 0;
    const now = yield* Clock.currentTimeMillis;

    /** The tag of the failure, or null when the service answers. */
    const answer = <E extends { readonly _tag: string }, R>(
      asked: Effect.Effect<unknown, E, R>,
    ) =>
      Effect.result(asked).pipe(
        Effect.map((result) => (Result.isSuccess(result) ? null : result.failure._tag)),
      );
    /**
     * The last resort. When the service that failed this email answers something else, the
     * fault is in the email: it stays unread and the run goes on. Otherwise the count starts
     * over and the run waits.
     */
    const giveUp = (service: "gmail" | "ai") =>
      Effect.gen(function* () {
        const down = yield* service === "gmail"
          ? answer(gmail.headers(token, id))
          : answer(extract(probe(now), categories));
        if (down === null) return yield* unread;
        yield* mailboxes.fail(lease, "temporary", { tries: 0, retryAt: now + waits.at(-1)! });
        return { again: false, failed: down };
      });
    // The job after the sixth try: the email itself may be what kills a job.
    if (tries > maxTries) return yield* giveUp("ai");

    // Counted before the body is fetched, so a killed job counts too.
    const wait = waits[Math.min(tries, waits.length - 1)]!;
    if (!(yield* mailboxes.countTry(lease, id, tries + 1, now + wait))) return rest;

    const failed = (service: "gmail" | "ai") => (cause: Cause.Cause<unknown>) => {
      const tag = tagOf(cause);
      // Neither is the email's doing, so neither counts.
      if (tag === "Conflict" || tag === "GmailReconnect")
        return Effect.as(
          mailboxes.fail(lease, tag === "Conflict" ? null : "reconnect", { tries, retryAt: 0 }),
          { again: false, failed: tag },
        );
      if (tag === "MailGone") return passOver(null);
      if (tries >= maxTries) return giveUp(service);
      return Effect.as(mailboxes.fail(lease, "temporary"), { again: false, failed: tag });
    };

    const fetched = yield* Effect.exit(gmail.body(token, id));
    if (Exit.isFailure(fetched)) return yield* failed("gmail")(fetched.cause);

    return yield* Effect.gen(function* () {
      // Disconnect may have landed while the body came in.
      if (!(yield* mailboxes.held(lease))) return rest;
      const reading = yield* extract(
        {
          from: source.from,
          subject: source.subject,
          receivedAt: source.receivedAt,
          ...fetched.value,
        },
        categories,
      ).pipe(Effect.catchTag("AiUnreadable", (error) => Effect.succeed(error)));
      return yield* keep(reading);
    }).pipe(Effect.catchCause(failed("ai")));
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
      run = { ...plan, pageToken: null, pass: 1, found: false, passed: [] };
    }
    const finish = Effect.as(mailboxes.finish(lease, lookedBack(run, mailbox)), rest);
    const query = searchQuery(run.senders, mailbox.emailAddress, run);
    if (query === null) return yield* finish;

    const access = yield* gmail.authorize(mailbox.tokens, lease.connectionId);
    if (access.sealed !== null && !(yield* mailboxes.renewTokens(lease, access.sealed)))
      return rest;
    const page = yield* gmail.list(access.token, query, run.pageToken);
    const done = new Set([
      ...run.passed,
      ...(yield* store.knownMessages(mailbox.emailAddress, page.ids)),
    ]);
    const id = page.ids.find((each) => !done.has(each));
    if (id !== undefined) return yield* readMail(claim, run, access.token, id, categories);

    if (page.next !== null) return next(yield* mailboxes.turnPage(lease, page.next));
    // Mail that leaves the search shifts the pages under a walk and can slide past it. So a
    // walk over several pages is done again, until one that is not the first finds nothing.
    if (run.pageToken !== null && (run.found || run.pass < 2))
      return next(yield* mailboxes.turnPage(lease, null, true));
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
      Effect.catchTag("GmailReconnect", (error) =>
        Effect.as(mailboxes.fail(lease, "reconnect"), { again: false, failed: error._tag }),
      ),
      Effect.catchTag("GmailPageExpired", () =>
        Effect.map(mailboxes.turnPage(lease, null), next),
      ),
      Effect.catchCause((cause) =>
        Effect.as(mailboxes.fail(lease, "temporary"), { again: false, failed: tagOf(cause) }),
      ),
    );
  });
