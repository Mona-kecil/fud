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

/** Ids a run remembers that leave no source. A forgotten one costs a header read. */
export const passedCap = 500;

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
  /** Ids this run has dealt with that leave no source: refused, or gone from Gmail. */
  readonly passed: ReadonlyArray<string>;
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
  /** Mail that failed the sender check, counted by domain. */
  readonly refusals: Readonly<Record<string, number>>;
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

  // These give it back.
  /** The id leaves no source. `refusedDomain` counts a failed sender check. */
  readonly refuse: (lease: Lease, messageId: string, refusedDomain: string | null) => Written;
  /** The current email has its source. */
  readonly recorded: (lease: Lease) => Written;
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

  // Cron reads across Owners, and only ids.
  readonly due: () => Effect.Effect<ReadonlyArray<Due>, StoreError>;
  /** Owners with rows in `pending: fx`. */
  readonly awaitingRates: () => Effect.Effect<ReadonlyArray<string>, StoreError>;
};

export class Mailboxes extends Context.Service<Mailboxes, MailboxesShape>()("fud/Mailboxes") {}
