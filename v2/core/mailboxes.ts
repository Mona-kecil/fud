// Where a mailbox run keeps its place. It is not part of the record, so it goes around
// `commit`. See docs/v2-architecture.md, "Mailbox runs".
import { Context, type Effect } from "effect";
import type { StoreError } from "./commit.ts";
import type { Sender } from "./model.ts";
import type { CurrentOwner } from "./services.ts";

/** A job's calls time out long before. */
export const leaseMs = 10 * 60_000;

/** How long after a run a mailbox is due again. */
export const dueAfterMs = 15 * 60_000;

const hour = 60 * 60_000;

/** The waits before each later try at a set-aside email. Then it waits for the Owner. */
export const retryWaits = [hour, 6 * hour, 24 * hour, 72 * hour, 168 * hour];

/** What stopped every try at an email. `killed`: the job died and could not say. */
export type Failure = "headers" | "body" | "model" | "store" | "killed";

export type SetAside = {
  readonly messageId: string;
  readonly reason: Failure;
  /** How often a later run has tried it again. */
  readonly tries: number;
  /** Null once the waits are used up: it waits for the Owner. */
  readonly nextTryAt: number | null;
  readonly at: number;
};

/** Every write names it, so a job that lost the mailbox writes nothing. */
export type Lease = { readonly connectionId: string; readonly token: string };

export type RunPlan = {
  readonly id: string;
  readonly from: number;
  readonly through: number;
  /** The run's own copy: a page token belongs to one search. */
  readonly senders: ReadonlyArray<Sender>;
};

export type Run = RunPlan & {
  readonly pageToken: string | null;
  /** Which walk over the window this is, from 1. */
  readonly pass: number;
  /** Whether this walk has made a source. */
  readonly found: boolean;
};

export type MailboxError = "temporary" | "reconnect";

export type Mailbox = {
  readonly connectionId: string;
  readonly emailAddress: string;
  readonly consentFrom: number;
  /** Sealed. Only `Gmail` opens them. */
  readonly tokens: string;
  readonly syncedThrough: number;
  readonly lastImportedAt: number | null;
  readonly lastError: MailboxError | null;
  readonly lookedBackAt: number;
  /** The senders whose whole window has been read. */
  readonly readSenders: ReadonlyArray<Sender>;
  readonly run: Run | null;
  /** The email being read, and how often a job has set out to read it. */
  readonly current: { readonly id: string; readonly tries: number } | null;
  readonly retryAt: number;
};

export type Claim = { readonly lease: Lease; readonly mailbox: Mailbox };

export type Due = { readonly ownerId: string; readonly connectionId: string };

type Owned<A> = Effect.Effect<A, StoreError, CurrentOwner>;

/** False when the lease no longer holds the mailbox, and then nothing was written. */
type Written = Owned<boolean>;

export type MailboxesShape = {
  readonly find: () => Owned<Mailbox | null>;
  /** Null when another job holds it, it waits, it needs a sign-in, or nothing is due. */
  readonly claim: (connectionId: string) => Owned<Claim | null>;

  // These keep the lease.
  readonly held: (lease: Lease) => Written;
  readonly begin: (lease: Lease, plan: RunPlan) => Written;
  readonly renewTokens: (lease: Lease, sealed: string) => Written;
  readonly countTry: (lease: Lease, messageId: string, tries: number, retryAt: number) => Written;
  /**
   * The ids the run is done with: they have a source from this mailbox, were refused or set
   * aside, or the run has passed them.
   */
  readonly dealt: (
    lease: Lease,
    mailbox: string,
    ids: ReadonlyArray<string>,
  ) => Owned<ReadonlyArray<string>>;
  /** The set-aside email longest due by `by`. */
  readonly dueRetry: (
    lease: Lease,
    by: number,
  ) => Owned<Pick<SetAside, "messageId" | "tries" | "nextTryAt"> | null>;
  /** Moves a set-aside email's schedule, before it is read: a job that dies has still tried. */
  readonly reschedule: (
    lease: Lease,
    messageId: string,
    tries: number,
    nextTryAt: number | null,
  ) => Written;

  // These give it back.
  /** Gone from Gmail, or no sender's. This run forgets it when it ends. */
  readonly pass: (lease: Lease, messageId: string) => Written;
  /** The sender's check failed. Kept, so no later run counts it again. */
  readonly refuse: (lease: Lease, messageId: string, domain: string) => Written;
  /** Every try failed. A new row is due after the first wait; an old one keeps its schedule. */
  readonly setAside: (lease: Lease, messageId: string, reason: Failure) => Written;
  /** The current email has its source. */
  readonly recorded: (lease: Lease) => Written;
  /** A set-aside email needs no further try. */
  readonly forget: (lease: Lease, messageId: string) => Written;
  /** To the next page, or with `again` to the first page of a new walk. */
  readonly turnPage: (lease: Lease, pageToken: string | null, again?: boolean) => Written;
  /**
   * Closes the window. `syncedThrough` moves to its end and never back. A run that looked back
   * is dated by its end too: after a long one the next look back is already due.
   */
  readonly finish: (lease: Lease, lookedBack: boolean) => Written;
  readonly fail: (
    lease: Lease,
    error: MailboxError | null,
    count?: { readonly tries: number; readonly retryAt: number },
  ) => Written;

  // For the Owner.
  readonly setAsides: () => Owned<ReadonlyArray<SetAside>>;
  /** Mail that failed the sender check, counted by domain. */
  readonly refusals: () => Owned<Readonly<Record<string, number>>>;
  /** Starts a set-aside email's schedule over, for the next run. False when there is none. */
  readonly retry: (messageId: string) => Owned<boolean>;

  // Cron reads across Owners, and only ids.
  readonly due: () => Effect.Effect<ReadonlyArray<Due>, StoreError>;
  /** Owners with rows in `pending: fx`. */
  readonly awaitingRates: () => Effect.Effect<ReadonlyArray<string>, StoreError>;
};

export class Mailboxes extends Context.Service<Mailboxes, MailboxesShape>()("fud/Mailboxes") {}
