# fud V2 architecture (draft)

Status: draft for Owner review. Steps 1 and 2 are built in `v2/`. Step 3 is in progress.

## Goal

fud V2 records every rupiah an Owner in Indonesia sends and receives. It reads bank email from Gmail with AI, so any bank works. The record holds up at tax time. An agent works on the record through MCP. A web UI shows the record and fixes it. Existing data carries over.

## Decisions taken

| Area | V2 |
| --- | --- |
| Market | Indonesia only. IDR base, Bahasa Indonesia, Indonesian tax year |
| Stack | Effect on the backend. Effect UI on the frontend |
| Capture | Gmail OAuth sync, plus uploads and CSV through MCP |
| Extraction | AI for every source. Hand-written Parsers are deleted |
| Models | `gemini-3.8-flash` for every source: email text, CSV, images, audio and PDF. Chosen in the step 0 eval. DeepSeek leaves with Tanya Fud |
| Agent | MCP only. No agent in the UI. Tanya Fud is deleted |
| Scope | Cashflow: money in, money out, own-account moves, net |
| Tax | Source link and edit trail on every row, locked years, IDR conversion, year-end balances |
| Categories | Per-Owner data, seeded from defaults |
| Database | Behind a `Store` interface. D1 is the first adapter |
| Kept | Export, Repeating Payments (new algorithm), Transfer check, undo, the Gemini egress Worker |
| Cut | Push alerts, Home projection, the web-to-API proxy, SvelteKit |
| Data | Every row carries over. Only push and derived Home tables drop |

## Two shapes considered

**A. Event log.** Store only facts: "email extracted", "Owner set category". Derive every view from the log. The trail comes free. The cost: every read needs a projection, and projections are what V1's Home layer already pays for in drift checks.

**B. Rows plus a change log.** Transactions, payees and categories are plain rows. One write operation changes rows and appends the change log atomically. Reads are plain queries.

**Pick B.** Each piece of state has one owner (its row). The change log has one writer (`commit`). Reads stay simple. The trail and undo still come from the log. B also ports to any database with transactions, which keeps the `Store` interface small.

## Layout

One repo, one API Worker (plus the Gemini egress Worker), five folders.

```text
core/     pure rules and service interfaces; no I/O
  model.ts      Effect Schemas and types below
  commit.ts     Edit, planCommit, undo, and commit over an adapter's port
  money.ts      minor units, IDR conversion
  calendar.ts   WIB, WITA and WIT days, months, tax years
  flow.ts       spent, income, refunds, net
  transfer.ts   which transfers need an own-account question
  repeating.ts  repeating series, money in and out
  tax.ts        tax-year summary
  ground.ts     checks an Extraction against its source
  match.ts      whether two sources describe one payment
  report.ts     PDF, XLSX, CSV building
  services.ts   Store, Ai, Fx, Gmail, Clock tags
  api.ts        HttpApi definition shared by server and UI
store/
  memory.ts     Store in memory, for tests
  contract.ts   the tests every adapter passes
  d1/           Store implemented on D1
ingest/   outside input → pending or posted transactions
  senders.ts    which mail fud may open; the Gmail search; the sender check
  gmail.ts      Google HTTP: token refresh, search, headers, body
  html.ts       HTML → text
  redact.ts     masks account, card, NIK, phone and email
  prompt.ts     the prompt and its JSON schema
  gemini.ts     Ai over Gemini
  fx.ts         Fx over Frankfurter
  plan.ts       one read source → the edits it makes; pure
  sync.ts       one step of a mailbox run
  eval/         V1 fixtures through extract and ground
mcp/      tool schemas and grant checks over core and ingest
ui/       Effect UI app, built to static files; talks to the server through the HttpApi client
worker.ts builds the Layers; fetch → api, mcp, static files; scheduled and queue → ingest
```

Import rules, enforced by ESLint:

- `core` imports only `effect`.
- `store/d1` imports `core`. Nothing else imports `store`.
- `worker.ts` is the only place that picks the `Store` adapter.
- `ingest` and `mcp` import `core`. `mcp` imports `ingest` for uploads.
- `ui` imports `core/model.ts` and `core/api.ts` only.
- Nothing outside `ingest` calls an AI provider.

Moving to another database means writing `store/<name>` and changing one line in `worker.ts`. `core`, `ingest`, `mcp` and `ui` do not change.

## Effect services

```ts
class CurrentOwner extends Context.Service<CurrentOwner, Owner>()("fud/CurrentOwner") {}

class Store extends Context.Service<Store, {
  readonly transactions: (q: TxQuery) => Effect<Page<Transaction>, StoreError, CurrentOwner>;
  readonly categories: () => Effect<ReadonlyArray<Category>, StoreError, CurrentOwner>;
  readonly payees: (q: PayeeQuery) => Effect<Page<Payee>, StoreError, CurrentOwner>;
  readonly changes: (q: ChangeQuery) => Effect<Page<Change>, StoreError, CurrentOwner>;
  readonly commit: (
    actor: Actor,
    edits: ReadonlyArray<Edit>,
    guard?: Guard,
  ) => Effect<ChangeId | null, CommitError, CurrentOwner>;
  readonly undo: (actor: Actor, change: ChangeId) => Effect<ChangeId | null, CommitError, CurrentOwner>;
}>()("fud/Store") {}

class Ai extends Context.Service<Ai, {
  readonly extract: (input: ExtractInput) => Effect<Extraction, AiError>;
}>()("fud/Ai") {}

class Fx extends Context.Service<Fx, {
  readonly rate: (currency: string, date: LocalDate) => Effect<Rate, FxUnavailable>;
}>()("fud/Fx") {}
```

- The door check sets `CurrentOwner` once per request from the verified WorkOS token. Nothing else creates one. Jobs set it to the Owner the job belongs to.
- `Store` also reads and writes sources, accounts, balances, settings and the Gmail connection, in the same shape as above.
- Every `Store` read and write needs `CurrentOwner` in context. The adapter binds the Owner to every query. Code above the `Store` never passes an Owner id by hand, so a query without an Owner does not type-check.
- Errors are tagged and appear in the type. `YearLocked`, `Conflict` and `GuardFailed` reach the UI and MCP as specific messages.
- Effect Schema replaces Zod for parsing input, D1 rows, AI output and the HTTP API.
- Tests swap in an in-memory `Store`, a fake `Ai` and a fixed `Clock`. The D1 adapter gets its own contract tests, which every future adapter must also pass.

## Core types

```ts
export type Minor = number & Brand<"Minor">;
export type Money = { amount: Minor; currency: string };
export type Direction = "out" | "in";

export type CategoryKind = "spending" | "income" | "internal";

export type Category = {
  id: string;
  label: string;
  kind: CategoryKind;
  taxKind: TaxKind | null;
  inRepeatingPayments: boolean;
  archivedAt: number | null;
};

export type Account = {
  id: string;
  institutionText: string;
  last4: string | null;
  label: string;
  archivedAt: number | null;
};

export type Source =
  | { kind: "gmail"; mailbox: string; messageId: string; from: string; subject: string; receivedAt: number }
  | { kind: "upload"; media: "image" | "audio" | "pdf"; consentId: string }
  | { kind: "csv"; consentId: string }
  | { kind: "manual"; actor: Actor };

export type Extraction = {
  model: `gemini@${string}` | `parser:${string}`;
  promptVersion: string;
  extractedAt: number;
  items: ReadonlyArray<ExtractedItem>;
};

export type ExtractedItem = {
  amountText: string;
  feeText: string | null;
  totalText: string | null;
  statedIdrText: string | null;
  dateText: string | null;
  timeText: string | null;
  direction: Direction;
  parties: ReadonlyArray<{ text: string; role: "payer" | "payee" | "merchant" | "bank" | "other" }>;
  accountText: string | null;
  referenceText: string | null;
  bankTransfer: boolean;
  suggestedCategoryId: string | null;
  categorySure: boolean;
  itemText: string | null;
  note: string | null;
};

export declare function resolveItem(
  item: ExtractedItem,
  context: { ownerNames: ReadonlyArray<string>; receivedAt: number; zone: TimeZone },
): ResolvedItem | Unresolvable;

export type PendingReason = "grounding" | "draft" | "fx" | "duplicate";

export type Sender =
  | { kind: "domain"; domain: string }
  | { kind: "forwarded"; subject: string };

export type Settings = {
  zone: TimeZone;
  transferCheckMinIdr: Minor;
  ownerNames: ReadonlyArray<string>;
  senders: ReadonlyArray<Sender>;
};

export type Transaction = {
  id: string;
  sourceId: string;
  itemIndex: number;
  alsoSourceIds: ReadonlyArray<string>;
  status: "posted" | "pending";
  pendingReason: PendingReason | null;
  occurredAt: number;
  money: Money;
  idr: { amount: Minor; rate: string; rateDate: LocalDate; rateSource: "statement" | "frankfurter" | "owner" } | null;
  direction: Direction;
  payeeKey: string;
  counterparty: string;
  accountId: string | null;
  categoryOverrideId: string | null;
  reference: string | null;
  bankTransfer: boolean;
  note: string | null;
  deletedAt: number | null;
};

export type Actor =
  | { kind: "owner" }
  | { kind: "agent"; consentId: string }
  | { kind: "system"; job: string };

export const timeZones = { WIB: "Asia/Jakarta", WITA: "Asia/Makassar", WIT: "Asia/Jayapura" } as const;
export type TimeZone = keyof typeof timeZones;
```

What the money means lives on the category, not the row, so one category change reclassifies every row. A row with a `categoryOverrideId` uses that category; any other row uses its payee's. How a row counts, in `core/flow.ts`:

| Direction | Category kind | Counts as |
| --- | --- | --- |
| out | spending | spent |
| in | spending | refund, lowers spent |
| in | income | income |
| out | income | income reversal, lowers income |
| either | internal | nothing (own-account move) |
| either | none yet | uncategorized, shown apart |

This table replaces V1's three flags: `direction`, `incoming` and the `own` group.

## Writes

```ts
export type Edit =
  | { op: "create"; entity: "source"; row: SourceRecord }
  | { op: "create"; entity: "transaction"; row: Transaction }
  | { op: "create"; entity: "category"; row: Category }
  | { op: "create"; entity: "account"; row: Account }
  | { op: "set"; entity: "transaction"; id: string; set: Partial<EditableTransaction> }
  | { op: "set"; entity: "category"; id: string; set: Partial<Omit<Category, "id">> }
  | { op: "set"; entity: "account"; id: string; set: Partial<Omit<Account, "id">> }
  | { op: "set"; entity: "payee"; key: string; set: Partial<Omit<Payee, "key">> }
  | { op: "set"; entity: "balance"; accountId: string; year: number; set: { amount: Minor | null } }
  | { op: "set"; entity: "dismissal"; series: SeriesKey; set: { endedAt: number | null } }
  | { op: "set"; entity: "taxYear"; year: number; set: { lockedAt: number | null } }
  | { op: "set"; entity: "settings"; set: Partial<Settings> };

export type Guard = { gmailConnectionId?: string; head?: number };

export type CommitError =
  | YearLocked | YearHasPending | Conflict | Duplicate | NotFound | GuardFailed | StoreError;
```

`commit` runs in three parts. Only the outer two touch the database.

1. **Load.** One batch reads the Owner's latest change number and every row the edits name.
2. **Plan.** `planCommit` in `core/commit.ts` is pure. It checks the rules and returns one entry per changed row, with the whole row before and after.
3. **Append.** One atomic batch writes the change, its entries and the rows.

**The change number is the lock.** `changes` has the primary key `(ownerId, seq)`, and a commit writes the number after the one it loaded. If another commit landed in between, that number is taken, the batch rolls back, and `commit` loads and plans again. It gives up with `Conflict` after five tries. A commit that lands therefore planned against the current rows. No row needs a version column.

**Guards sit in the same batch.** The insert into `changes` selects from the live Gmail connection, or from a live write grant when the actor is an agent. When neither exists it inserts nothing, the entries break their foreign key, and the batch rolls back with `GuardFailed`. If another commit took the number as well, the entries collide with that commit's entries instead. The batch still rolls back, and the next try returns `GuardFailed`. The grant check comes from the actor, so no MCP tool can forget it. This is the only foreign key in the schema.

**`head` pins a plan to what it read.** Ingestion picks a match and a category from rows it read before the commit. It passes the change number it read. If that number has moved, `commit` fails with `Conflict` at once, and ingestion reads and plans again. The model is not called again.

Rules in `planCommit`:

- A transaction whose local date, before or after the edit, falls in a locked year fails with `YearLocked`. One edit is exempt: a change to `alsoSourceIds` alone. So does a balance for that year, and a time zone change while any year is locked. A year counts as locked when it is locked both before and after the commit, so one commit can edit a row and lock its year, and undo can reverse it.
- Locking a year with pending rows fails with `YearHasPending`.
- A second source with the same mailbox and message id, or a reused id, fails with `Duplicate`, which names the existing row. A reference may repeat: bills, tips and refunds reuse one.
- An edit to a missing row, or one that points at a missing category, account or source, fails with `NotFound`.
- An edit that changes nothing writes nothing. When every edit is empty, `commit` returns `null`.

**Rows never vanish.** Payees, balances, dismissals, tax years and settings have a default, so an edit sets them and clearing one sets it back. Delete sets `deletedAt` on a transaction and `archivedAt` on a category or account.

**Undo** is a commit too. It restores the `before` row of each entry. An undone create is deleted or archived, and its source stays, so the same email cannot come back. It fails with `Conflict` when a later change touched any of the same rows. Undoing an undo is a redo.

`commit` and `undo` are written once, over a small port with `load` and `append`. An adapter supplies that port and the reads. The in-memory adapter and D1 pass the same contract tests.

This replaces V1's soft-delete columns, group-change batches, spending-rule revisions and group versions.

Two shapes were compared. The other put the rules in D1 triggers and checked a version on each row. It guards against a write that skips `commit`, but the rules would live in SQL, each new database would need them again, and tests could not reach them without one.

**Locking stores the filed totals.** Kind and tax kind live on the category, so a later category or payee edit would change what a locked year adds up to. The tax export step makes locking save that year's summary, and the export of a locked year prints the saved one. Until then, locking protects the rows only.

## Ingestion

```text
Gmail search (Owner's sender list)
  → metadata check (sender, subject, date, size)
  → fetch body → HTML to text → redact
  → extract (Gemini, JSON schema, via the egress Worker)
  → ground → commit (posted or pending)
  → discard body
```

- **Senders are data.** `settings.senders` lists the mail fud may open. A shared default list ships as seed data. Owners change it in the UI or through MCP, and undo works. No bank appears in code. There are two kinds:
  - `domain` matches the sender's address domain and its subdomains, never the display name or the local part.
  - `forwarded` matches mail the Owner sent from the connected mailbox with that exact subject. V1 read forwarded Apple receipts this way.

  Gmail search covers only these, so fud never opens other mail. A domain is a lowercase hostname, a subject holds no quote or line break, and an Owner keeps at most 50. With no sender there is no search. A new sender starts a run over the whole consent window. Known message ids cost nothing.
- **Authenticated senders only.** Before fetching a body, fud reads the topmost `Authentication-Results` header, which must be the one Gmail's own server wrote. DMARC must pass for the sender's domain. When Gmail reports no DMARC verdict (`none`, `temperror` or `permerror`), a DKIM pass counts if its signer is the sender's domain or a parent of it, and is the listed domain or below it. A forwarded message must carry Gmail's `SENT` label instead. fud counts refusals per domain, so the Owner can see that a sender's mail fails the check. A forged bank email from another server never reaches the record.
- Bank newsletters from a matched domain cost one extraction each and return zero items.
- **Redaction** runs before any AI call. Each run of ten or more digits, however it is grouped, becomes a tag such as `[#1]`, and each email address `[@1]`. Figures that plainly read as money or a date stay. The digits stay in the Worker. The model copies the tag, and code puts the digits back in an amount, a date, a time or a reference. Anywhere else, such as an account or a party, only the last four return. So a number hidden by mistake costs nothing, and the rule can lean toward hiding.
- **One call per email** returns the items and a category from the Owner's own list, with `categorySure`. V1's separate Payee AI call goes away. A sure answer becomes the Payee's category, an unsure one its suggestion. A Payee that has a category keeps it. A sure answer whose kind does not fit the direction, spending for money in or income for money out, is only a suggestion: a deposit filed as spending would count as a refund. The model never sees `internal` categories, since a wrong one would hide money from Spent.
- **Media** (receipt photos, voice notes, PDFs) goes to Gemini through the egress Worker, as in V1.
- **The model copies, code decides.** The model returns text exactly as written and labels from fixed lists. It never computes. `resolveItem` in `core` parses amounts and dates, uses a stated total or adds the fee, falls back to the receive time when the email has no date, and picks the counterparty from the parties after dropping the Owner's own names. It is pure and unit-tested.
- **Grounding** checks that every `*Text` field and the chosen party appear verbatim in the redacted text, the subject or the sender, as whole words and whole numbers: `Rp 1.500` is not found inside `Rp 1.500.000`. A time printed with AM or PM must keep it. A note that fails is dropped. A failure posts the row as `pending: grounding`, out of every total until fixed. Media has no text to check, so media items always start as `pending: draft`.
- **Extract once.** The stored Extraction is the record. fud re-extracts a source only when the Owner asks, and that re-extraction is a `commit` with a trail.
- **Dedupe** by Owner, mailbox and message id. Two messages about one payment go through matching.
- **An email the model cannot read** (refused, cut short, unparseable, or no usable body) becomes a source with no Extraction. It shows as unread. Every other failure counts as temporary, and "Mailbox runs" says when to set the email aside.
- **An item that cannot become a row** keeps its source and Extraction and makes no transaction. This covers an amount nobody can parse and a payment dated in a locked year. Such a source shows as unrecorded, next to the unread ones, so no money goes missing in silence.
- **Accounts.** An item takes an account when the last four digits it prints match exactly one live account. Ingestion never creates one.
- **A transfer between the Owner's own accounts** can name only the Owner. The Owner's name is then the counterparty.
- **Same payment, two sources.** See below.
- **Bodies** never reach the database, R2 or logs.

### Same payment, two sources

A merchant receipt and a bank alert often describe one charge. Posting both counts the money twice. Linking two real payments loses one. V1's record shows both cases: 262 Grab receipts pair with a bank charge of the same amount that prints their booking code, almost all within an hour. The record also holds 82 pairs of separate payments with the same amount within an hour. So amount and time alone never link.

`core/match.ts` compares a new item with live rows in the same direction. **An automatic link needs proof. Anything less asks the Owner.** A wrong question costs a tap. A wrong link loses money in silence.

Each side carries the money its source printed: amount, total, amount plus fee, and stated rupiah. Two sides have

- **equal money** when the amounts they would record are the same, stated rupiah included when both state it, and
- **related money** when any printed figure of one equals one of the other in the same currency. A shop prints Rp 100.000 where the bank prints that plus a Rp 2.500 fee. An SGD receipt meets the bank alert that prints both SGD and rupiah.

Two sides are **close** when their printed times are within 1 hour. Where one side prints no time, they are close when their local days are at most one apart, since Apple prints the date in California.

| Evidence | Result |
| --- | --- |
| Same sender, every copied field, item name and note the same, time printed to the second | link: the bank sent it twice |
| Same sender, every copied field the same, item name or note not | ask: a tip can match its fare |
| Other sender, equal money, within 3 days, and one side's reference equals the other's or appears as a whole word in its counterparty, one candidate | link |
| Same sender, every copied field the same, no time or no seconds | ask |
| Same sender, same reference and equal money, within 3 days, anything else differs | ask |
| Other sender, a reference fits as above, but the money is not equal or two rows fit | ask |
| Other sender, equal or related money, close, no reference that fits | ask |
| Other sender, equal money, within 24 hours, no reference that fits, and no two booking codes of one series | ask |
| Other sender, both rupiah, amounts at most Rp 10.000 apart, close, counterparties share a distinctive word | ask: the bank may have folded its fee in |
| Other sender, different currencies, close, counterparties share a distinctive word | ask |
| Anything else | a new row |

**Booking codes of one series** share a prefix and a length, as Grab's `A-7X00001` and `A-7X00002` do. When each side prints one and none is the same, they are two purchases. No other pair of marks says so. A bank numbers its own transfers and prints terminals, dates and cards beside a shop's name, and one payment can carry `INV-2026-8899` in the receipt and `T4K892` in the alert. V1 holds 82 pairs of one sum within an hour and 360 within a day, so this question is often needless. It costs a tap, and a missed one counts money twice.

- To ask is to post the item as `pending: duplicate`. It stays out of every total until the Owner answers. The screen finds the candidates again with the same function, so the row stores no pointer.
- To link is to add the source to the row's `alsoSourceIds`, and to fill an empty note. The row keeps its money, counterparty and time. A stated rupiah amount replaces a market rate.
- "Every copied field" leaves out the item name and the note, since the model's wording drifts there. They are compared apart, whatever their case and spacing. A match on the copied fields is proof only when the name and note match too. A name or note on one side only is a difference. A resend whose wording drifted asks, and that is the price: a Grab tip can repeat its ride's code, time and sum.
- **One charge takes one source per sender.** A row that already has a source from the item's sender is only a candidate for the same-sender rules. The sender is the matched domain. For forwarded mail it is the subject, since all of it comes from the Owner's address.
- **Only a posted row or one in `pending: fx` takes a link.** Evidence that points at any other pending row asks.
- **The answers.** "Another payment" posts the row. "Same payment" keeps one of the two rows, deletes the other and moves its sources over. By default it keeps the row whose rupiah a source printed over one priced at a market rate, then the larger amount, since that one includes the fee. The edits hold whole source lists, so whoever commits an answer pins `head`.
- **A row in a locked year still takes a source.** `commit` lets `alsoSourceIds` change there and nothing else, since no money moves. Without that, the row looks as if its receipt never came, and another payment's receipt can take the place.
- **"Same payment" onto a row that waits as a duplicate** leaves the kept row waiting, since its own question is still open.
- **A deleted row still answers for its mail.** Proof that points at one asks. So do the same-sender rules above, and equal money from another sender when the two are close or a reference fits. The Owner may have deleted that payment, or only one copy of it.

**A reference proves less than it seems.** A bill can print the customer's number as its reference, the same one each month, often for the same amount. A Grab tip reuses its ride's booking code and pickup time. So a reference counts only within 3 days and only with equal money.

**Receipts with no bank charge post.** V1 kept 286 Grab receipts out of the record because no BCA charge printed their code. V2 posts such receipts, since the ride was paid some other way. A wallet top-up then needs an `internal` category, or the money counts at the top-up and again at the ride. Rows from V1 stay as they are.

### Mailbox runs

A run covers one mailbox from its last finished time to the moment it began. Its place lives on the connection row: run id, window, senders, page token, the email in hand with its count, and a lease that lets one job work at a time. Mail that leaves no source lives in `mailSkips`.

- **One email per job.** A job claims the lease, lists the page, drops the ids the run is done with, reads the first one left, commits it, clears the lease, and only then queues the next job. The free plan allows 50 D1 statements per job. The costliest email spends 35, and 45 with its commit beaten twice. `record` plans at most three times in one job.
- **The database holds the progress.** A lost or repeated job lists the same page and drops the same ids: those with a source from this mailbox, and those in `mailSkips`. The queue message holds only the Owner and the connection.
- **The lease outlives the job.** It lasts ten minutes, and one job's calls time out long before. Every write names the lease, so a job that lost it writes nothing.
- **A walk over pages repeats.** Gmail pages by offset, so mail that leaves the search slides the rest up past the token. A walk over more than one page runs again until a walk after the first records nothing. The daily look back finds what two removals in two walks slide past.
- **Only the model calls an email unreadable.** An email becomes a source with no Extraction when Gemini says it cannot read it, or when it is too large to send. A large one is known from its headers, and its body is never fetched. A failed call or a dead job never marks an email unread.
- **One bad email never blocks the rest.** The row names the email in hand and counts its tries. A job counts the try before it fetches anything, so a job Cloudflare kills still counts. The waits are 1, 3, 8, 16 and 32 minutes, an hour in all, and the whole mailbox waits with them. When the sixth try fails, the email is set aside and the run goes on. A `Conflict` in the Store, a refused token or a refused sign-in does not count. A refused guard ends the job, since the mailbox is gone.
- **A set-aside email comes back.** Its row holds why: `headers`, `body`, `model` or `store` for the part that failed last, and `killed` when the tries were counted and no failure was written. A later run tries it once when its turn is due, about 1 hour, 6 hours, 1 day, 3 days and 7 days after the one before. The turn moves before the read, so a job that dies has had it. After the last turn the email waits for the Owner. `Mailboxes.setAsides` lists these rows and `retry` starts one over. The screen and MCP use both.
- **`mailSkips`** holds the Owner, connection, message id, reason, the domain of a failed check, tries, next turn and time. No address, subject or content. A disconnect deletes its rows, and so does a connection that replaces another. Mail that failed the sender check stays, so a look back does not count it twice, and the refusals for a domain are a count of rows. Mail that matched no sender or left Gmail stays for its run alone, since a sender added later may match it.
- **A run keeps its own copy of the senders and its window**, since a Gmail page token belongs to one search. It starts over when one of its senders is removed. It covers from the later of the consent date and ten minutes before `syncedThrough`, to the moment it began. Once a day it starts seven days earlier, for bank mail the Owner rescues from spam, and never before the consent date.
- **The window closes last.** When the walk is done and each due email has had its turn, `syncedThrough` moves to the end of the window, never to the present and never back. A set-aside email does not hold it.
- **A new sender needs no flag.** The row lists the senders whose whole window has been read. A run that begins with any other sender in `settings.senders` covers the whole consent window. When it ends, the run's senders become that list. So a sender added back by the screen, an agent or an undo is read again.
- **Cron** runs every five minutes. It only queues jobs: due runs, stalled runs, and once an hour one job per Owner with rows in `pending: fx`. A mailbox is due 15 minutes after its last run.
- **A failed job queues nothing.** Cron finds the run. The same holds for a page token Gmail no longer knows: the job clears it and logs the tag.
- **Disconnect** deletes the connection row. Every commit carries that connection as its guard, so a job in flight writes nothing after it. The job checks the connection again before it fetches a body and before it calls Gemini.
- **A refused sign-in** marks the connection `reconnect` and stops its runs until the Owner signs in to Google again. Only a refused refresh token or a missing scope says that. A 401 speaks of the access token alone: a stored one is renewed for one more try, and a new one leaves the renewal to the next job. Stored tokens that will not open count as temporary, so a wrong key does not sign everyone out.
- **A job's pure steps run once at startup** on a made-up email (`ingest/warm.ts`), so a fresh isolate compiles them outside a job. The first job still costs more CPU than the 10 ms the free plan names, and real Cloudflare numbers are due before cutover.

The mailbox state is not part of the record. It has its own service, `Mailboxes`, with a memory and a D1 adapter and one contract.

Connecting and disconnecting Gmail need a signed-in screen, so they come with the UI. Until then V2 can use a connection carried over from V1.

### Evaluation

V1 fixtures become an eval set. Each fixture keeps the V1 Parser output as the expected result. `pnpm eval` (key from Deadbolt; answers are cached) runs every fixture through `extract` and `ground` and reports matches, misses and wrong amounts. The run fails on any item that would post with a wrong amount, currency or direction, on an item too many, and on a match count below the baseline. An item that fails grounding is not a match. Grab receipts count like any other. Fixtures from any new bank join the set the same way.

## Foreign currency

1. If the email states the IDR amount charged, use it. `rateSource: "statement"`. This is what the bank took, so it beats any market rate.
2. Otherwise call Frankfurter once for that currency and the transaction's date: `GET https://api.frankfurter.dev/v1/<date>?base=<currency>&symbols=IDR`. It is free, needs no key and serves historical rates. Store the rate and the date it is for on the row; a weekend gets Friday's. `rateSource: "frankfurter"`.
3. Cache rates by currency and date, so a backfill makes one call per currency per day.
4. If Frankfurter lacks the currency or fails, the row stays `pending: fx`. Cron tries an outage again. A currency Frankfurter does not serve is remembered and not asked again for a week. Only a refusal for a recent date says that. An old or future date says nothing about the currency, and never holds back other rows. After a refusal for an old date, fud asks once for yesterday's rate, which tells the two apart. The Owner can type the rate at any time. A row that waits with the Owner's rate, or a figure the bank stated, posts with it and asks for none. One mail asks for one rate, and its other dates wait for cron, since a job has 50 D1 statements. The cron commit pins `head`, so it never writes over the Owner's rate or a deleted row. `rateSource: "owner"`.

The call sends only a currency code and a date. Rates are stored, never fetched again, so a filed year never changes.

## Reads

Plain queries with indexes on `(ownerId, occurredAt)` and `(ownerId, payeeKey, occurredAt)`. Home reads today and the current month on each request. The Home projection, its triggers and the hourly drift check are deleted. Add a cache only when a measured Home read is slow.

## Repeating Payments

Pure function in `core/repeating.ts`, run on read.

1. Group posted rows by payee, currency and direction. Money in counts, so salary is a series.
2. Inside each group, cluster by amount within a tolerance, so two Apple subscriptions form two series.
3. Need three or more payments. Fit the cadence to week, month, quarter or year from the median gap.
4. Allow one missed period. Allow amount drift inside the tolerance.
5. Next date comes from the last payment plus the cadence, clamped to month length.
6. An Owner can dismiss a series. That dismissal is a row, as in V1.

Property tests (tear) cover drift, missed periods, interleaved series and month-end dates. Before it ships, run it over real history and review the output.

## Tax

- **Tax kinds** are a fixed list in `core/tax.ts`, matching the lines of the current personal annual return (SPT Tahunan in Coretax). The law fixes these lines, so they belong in code. Categories stay data: each Owner maps their categories to tax kinds. fud never decides tax treatment. The Owner maps, fud sums.
- **Tax year** is the calendar year in the Owner's time zone: WIB, WITA or WIT, default WIB. `taxYears(ownerId, year, lockedAt)`. Locking needs no pending rows in that year.
- **Balances**: one row per account per year end, typed by the Owner. No statement needed.
- **Annual export**: totals per tax kind, every transaction behind each total with a Gmail link, year-end balances, rates used, and the change log for that year.

## MCP

About ten tools in place of V1's thirty:

| Tool | Does |
| --- | --- |
| `get_overview` | in, out, net and top categories for a period |
| `list_transactions` | filter by period, category, payee, status |
| `edit` | any list of `Edit`s; returns a change id |
| `undo` | reverse one change |
| `list_changes` | the change log |
| `manage_categories` | create, rename, archive, set kind and tax kind |
| `review_pending` | list pending rows with reasons |
| `ingest` | start an upload, read CSV, or record a typed payment |
| `get_repeating` | repeating series |
| `export_report` | period or tax-year report |
| `get_account_status` | Gmail state, last sync, grant access |

Tool inputs and outputs are Effect Schemas from `core/model.ts`. Grants keep `read` and `write`. Tool descriptions tell the client to confirm before a change that touches many rows.

## UI

Effect UI, rendered in the browser. The server never renders pages.

- **Shell:** layout, navigation and loading placeholders, built once at deploy time into static files. Cloudflare serves them from the Worker's assets. Every visitor gets the same shell, so it holds no private data.
- **Data:** the browser calls `core/api.ts` through the client Effect derives from the HttpApi definition. There is one schema for each payload, not two. The API and MCP run the same handlers.
- **Sign-in:** a 401 from the API sends the browser to sign-in.
- **Fast reopen:** a service worker caches the shell. The browser keeps the last data it loaded, keyed by Owner id, and shows it at once while it fetches fresh data. One Owner's cached data never shows for another Owner.
- **Cost:** on a first visit from a new device, placeholders show for one API round trip.

Screens: Home (today, timeline, Transfer check), Month (in, out, net, categories, repeating), History (search), Pending, Categories and tax kinds, Accounts and balances, Settings (Gmail, senders, AI clients, time zone, theme).

**Accepted risk:** Effect UI ships in `effect` 4.2 and its APIs are still marked experimental. The Owner accepted this risk on 2026-12-20. The UI depends only on `core/model.ts` and `core/api.ts`, so an API break stays inside `ui/`. The step 0 experiments still confirm browser mounting, routing and the bundle sizes.

## Data migration

Build and test the migration on a copy of production D1. Run it on production at cutover.

| V1 table | V2 |
| --- | --- |
| `transactions` | `transactions`, same ids. `debit`/`credit` → `out`/`in`. A deleted row stays deleted, and a change records who deleted it and when |
| `inboundEmails` | `sources` (gmail), same ids. A parsed email or Grab receipt gets an Extraction with `model: "parser:<id>"` and one item built from V1's stored values. An unrecognized one gets zero items. A failed one gets no Extraction |
| `ingestionSources` | `sources` (upload, csv, manual), same ids. An open draft becomes a `pending: draft` transaction. Rejected and expired drafts keep only their source |
| `grabReceipts` | `transactions.note` on the matching ride or tip, as V1 labels it. The receipt itself stays in its source's Extraction |
| `payees`, `payeeAiGroups` | `payees`. The category V1 shows, whether saved, matched by rule or guessed with confidence, becomes the category. An unsure guess becomes the suggestion |
| `domain/groups.ts` | `categories`, seeded per Owner with the same ids and Indonesian labels. `own` → internal, the rest → spending |
| incoming money in V1 | a seeded income category on the row. A row whose Payee is in `own` stays internal |
| foreign rows | `pending: fx`. V1 leaves them out of Spent, and V2 does too until step 3 adds the rate |
| `gmailConnections.sources` | `settings.senders`: each V1 source becomes its sender domain, and Apple becomes its forwarded subjects. V1's `receipts` source, any sender with a receipt subject, has no V2 match and drops. It never made a transaction in V1's record |
| `ownerSpendingRules` | `settings.transferCheckMinIdr` from V1 `alertIdr` × 100 (rupiah to minor units), history into `changes`. Pace thresholds drop with pace |
| `groupChangeBatches` (applied) | `changes`, in order. A closing `migration` change covers any Payee whose category moved outside a batch, so undo of an old batch refuses when it should. A batch that confirmed the category V1 already showed changed nothing, so it leaves no change |
| `repeatingPaymentEnds` | dismissed series, with the amount taken from the series V2 finds up to that payment |
| `gmailConnections` | kept. V1's senders count as read up to `syncedThrough`, so V2 starts where V1 stopped and does not read old mail again. V1's run is dropped. An error other than `reconnect` becomes `temporary` |
| `mcpGrants`, `ownerAnalytics` | kept |
| `ownerPreferences` | dropped. V1 already ignores the saved group list |
| `gmailStates`, `mediaUploads` | dropped. They hold sign-ins and upload links that expire in minutes |
| `pushSubscriptions`, `monthAlerts` | dropped (push is cut) |
| `ownerDailySpending`, `ownerHomeState`, `homeChecks`, `ownerGroupVersions` | dropped (derived) |

V1 rows keep their V1 extraction. They are not re-extracted.

Convex stamped V1 rows with a fraction of a millisecond. V2 keeps the whole one. Every V2 time is a whole number of milliseconds.

A run replaces an Owner's migrated rows as a whole, so it can repeat until cutover. It refuses once that Owner has a change made in V2, or once V2 has run, connected or removed their mailbox.

**Migration check.** The script fails on any difference in:

- **Money, per Owner and month.** V1 Spent equals V2 spent, minus refunds, plus uncategorized money out, minus uncategorized money in. V1 counts a row with no group toward Spent, in both directions. V2 shows it apart until it has a category.
- **Rows, per Owner.** Every V1 transaction, email and ingestion source has exactly one V2 row, deleted ones included.
- **Categories.** Every transaction shows the category it showed in V1.

The script uses V1's own code for the V1 side, so it compares against what the Owner sees today. It also compares V1's stored daily totals. A second run changes nothing.

Rehearsed on a copy of production on 2026-12-22: 2,804 transactions, 3,889 sources, no difference. The production writer has not run.

## Build order

Each step ends in a state a reviewer can check.

0. **Experiments.**
   - One Worker serving the HttpApi, MCP and the static UI shell, with `scheduled` and `queue` handlers. Measure the bundle against the Worker size limit.
   - Effect UI mounted in the browser from a static shell, with routing, per-Owner cached data and offline reopen.
   - Gemini extraction on the V1 email fixtures, scored against V1 Parser output. Gemini on sample media.
1. **core**, test-first. Port the rules V1 tests pin: day boundaries, spent, dedupe keys, reports. Pace is dropped from V2 for now.
2. **store/d1** with the `Store` contract tests, plus the migration and migration check on a production copy.
3. **ingest**, in three parts. (a) Read one email: text, redaction, prompt, Gemini, with the eval set green. (b) Record it: matching, categories, rates, the edits. (c) Mailbox runs: senders, Gmail, the queue and cron.
4. **mcp** on core and ingest. This adds reading a source again when the Owner asks.
5. **ui** on the HttpApi.
6. **Cutover.** Create the production V2 database and add the migration command that writes to it. Today the command writes only to a local rehearsal database. Then run the migration, switch routes, delete V1.

## Proof

The Owner set these rules. They hold for every step.

- **Tests.** Every part gets property-based tests. A part that keeps state also gets a model-based test. Each test is seen failing against a planted bug.
- **Pictures.** Every UI change comes with a picture that marks the change with a red box, or a video that shows how it looks and behaves. They use made-up data.
- **Outside opinion.** Gemini 4 Neon at High reviews every design before it is built and every part before it is pushed. It gets the design or the code, not our conclusions. Each finding is checked by running it, then fixed or answered. The Owner hears what it found.

## Docs

Code is the source of truth. CONTEXT.md shrinks to a glossary of terms the code uses. PRODUCT.md and the V1 parts of AGENTS.md (SvelteKit, Parsers) get rewritten from V2 code at cutover. The privacy page changes in the same release as AI extraction.

## Open questions

None. Tax-kind research happens when the tax export is built.
