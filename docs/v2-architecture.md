# fud V2 architecture (draft)

Status: draft for Owner review. Nothing here is built yet.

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
  money.ts      minor units, IDR conversion
  calendar.ts   WIB, WITA and WIT days, months, tax years
  flow.ts       spent, income, refunds, net
  transfer.ts   which transfers need an own-account question
  repeating.ts  repeating series, money in and out
  tax.ts        tax-year summary
  report.ts     PDF, XLSX, CSV building
  services.ts   Store, Ai, Fx, Gmail, Clock tags
  api.ts        HttpApi definition shared by server and UI
store/
  d1/           Store implemented on D1
ingest/   outside input → pending or posted transactions
  gmail.ts      OAuth, search, fetch, sync cursor
  redact.ts     masks account, card, NIK and phone numbers
  extract.ts    any input → Gemini → Extraction
  ground.ts     checks Extraction against the source
  fx.ts         rate lookup
  pipeline.ts   source → extraction → grounding → commit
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
  ) => Effect<ChangeId, YearLocked | Conflict | GuardFailed | StoreError, CurrentOwner>;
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
  itemText: string | null;
  note: string | null;
};

export declare function resolveItem(
  item: ExtractedItem,
  context: { ownerNames: ReadonlyArray<string>; receivedAt: number; zone: TimeZone },
): ResolvedItem | Unresolvable;

export type PendingReason = "grounding" | "draft" | "fx";

export type Transaction = {
  id: string;
  sourceId: string;
  itemIndex: number;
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
  | { entity: "transaction"; id: string; set: Partial<EditableTransaction> }
  | { entity: "payee"; key: string; set: { categoryId: string | null } }
  | { entity: "category"; id: string; set: Partial<Category> }
  | { entity: "balance"; accountId: string; year: number; set: { amount: Minor } }
  | { entity: "settings"; set: Partial<Settings> };

export type Guard = { gmailGeneration: number };
```

- `commit` writes the rows and one `changes` row with before and after values in one atomic write. D1 uses a batch. Another database uses a transaction.
- It fails with `YearLocked` for a row whose local date falls in a locked tax year.
- `undo` commits the inverse edits. It fails with `Conflict` when a later change touched the same row.
- Delete is an edit that sets `deletedAt`. Rows never vanish.
- Ingestion commits with `actor: system` and a `Guard`. The store checks the Gmail connection generation inside the same atomic write, so a disconnected Gmail cannot write.

This one operation replaces V1's soft-delete columns, group-change batches, spending-rule revisions and group versions.

## Ingestion

```text
Gmail search (Owner's sender list)
  → metadata check (sender, subject, date, size)
  → fetch body → HTML to text → redact
  → extract (Gemini, JSON schema, via the egress Worker)
  → ground → commit (posted or pending)
  → discard body
```

- **Sender patterns are data.** Each Owner keeps a list of domain wildcards, such as `*example-bank.co.id`. A shared default list ships as seed data. Owners add and remove patterns in the UI or through MCP. No bank appears in code. A pattern matches the sender's domain, including subdomains, never the display name or the local part. Gmail search runs only over these domains, so fud never opens other mail.
- **Authenticated senders only.** Before fetching a body, fud reads the `Authentication-Results` header Gmail adds and requires DMARC to pass for the matched domain. A forged bank email from another server never reaches the record.
- Bank newsletters from a matched domain cost one extraction each and return zero items.
- **Redaction** runs before any AI call. It masks account and card numbers down to the last four digits, and masks NIK, phone numbers and email addresses. Amounts and dates stay.
- **One call per email** returns the items and a suggested category from the Owner's own list. V1's separate Payee AI call goes away. A saved Owner choice for that Payee always wins.
- **Media** (receipt photos, voice notes, PDFs) goes to Gemini through the egress Worker, as in V1.
- **The model copies, code decides.** The model returns text exactly as written and labels from fixed lists. It never computes. `resolveItem` in `core` parses amounts and dates, uses a stated total or adds the fee, falls back to the receive time when the email has no date, and picks the counterparty from the parties after dropping the Owner's own names. It is pure and unit-tested.
- **Grounding** checks that every `*Text` field and the chosen party appear verbatim in the redacted text, the subject or the sender. A failure posts the row as `pending: grounding`, out of every total until fixed. Media has no text to check, so media items always start as `pending: draft`.
- **Extract once.** The stored Extraction is the record. fud re-extracts a source only when the Owner asks, and that re-extraction is a `commit` with a trail.
- **Dedupe** by Owner, mailbox and message id, then by Owner and reference.
- **Same payment, two sources.** A merchant receipt and a bank alert often describe one charge. When a new item matches a posted row from another source on amount, currency and direction within a short time window, fud links it to that row as a second source instead of posting a new row. A near match goes to `pending` for the Owner to confirm.
- **Bodies** never reach the database, R2 or logs.

### Evaluation

V1 fixtures become an eval set. Each fixture keeps the V1 Parser output as the expected result. `pnpm eval:extract` runs every fixture through `extract` and `ground` and reports matches, misses and wrong amounts. A wrong amount that passes grounding fails the run. Fixtures from any new bank join the set the same way.

## Foreign currency

1. If the email states the IDR amount charged, use it. `rateSource: "statement"`. This is what the bank took, so it beats any market rate.
2. Otherwise call Frankfurter once for that currency and the transaction's date: `GET https://api.frankfurter.app/<date>?from=<currency>&to=IDR`. It is free, needs no key and serves historical rates. Store the rate on the row. `rateSource: "frankfurter"`.
3. Cache rates by currency and date, so a backfill makes one call per currency per day.
4. If Frankfurter lacks the currency or fails, the row stays `pending: fx` and the Owner types the rate. `rateSource: "owner"`.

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
| `transactions` | `transactions`. `debit`/`credit` → `out`/`in`. Soft deletes kept |
| `inboundEmails` | `sources` (gmail). `parse` → Extraction with `model: "parser:<id>"` |
| `ingestionSources` | `sources` (upload, csv, manual) |
| `grabReceipts` | `transactions.note` on the matching ride or tip |
| `payees`, `payeeAiGroups` | `payees` with category and suggestion |
| `ownerPreferences.groups` | `categories`, seeded per Owner from V1 groups. `own` → internal kind |
| incoming money in V1 | a seeded income category |
| `ownerSpendingRules` | `settings.transferCheckMinIdr` from V1 `alertIdr` × 100 (rupiah to minor units), history into `changes`. Pace thresholds drop with pace |
| `groupChangeBatches` (applied) | `changes` |
| `repeatingPaymentEnds` | dismissed series |
| `gmailConnections`, `gmailStates`, `mcpGrants`, `mediaUploads`, `ownerAnalytics` | kept |
| `pushSubscriptions`, `monthAlerts` | dropped (push is cut) |
| `ownerDailySpending`, `ownerHomeState`, `homeChecks`, `ownerGroupVersions` | dropped (derived) |

V1 rows keep their V1 extraction. They are not re-extracted.

**Migration check:** for every Owner and month, V2 spent plus uncategorized money out must equal V1 spent to the rupiah, and row counts must match. V1 counts rows with no group as spending. V2 shows them apart as uncategorized until a category is set. The script fails on any difference.

## Build order

Each step ends in a state a reviewer can check.

0. **Experiments.**
   - One Worker serving the HttpApi, MCP and the static UI shell, with `scheduled` and `queue` handlers. Measure the bundle against the Worker size limit.
   - Effect UI mounted in the browser from a static shell, with routing, per-Owner cached data and offline reopen.
   - Gemini extraction on the V1 email fixtures, scored against V1 Parser output. Gemini on sample media.
1. **core**, test-first. Port the rules V1 tests pin: day boundaries, spent, dedupe keys, reports. Pace is dropped from V2 for now.
2. **store/d1** with the `Store` contract tests, plus the migration and migration check on a production copy.
3. **ingest** with the eval set green.
4. **mcp** on core and ingest.
5. **ui** on the HttpApi.
6. **Cutover.** Run the migration, switch routes, delete V1.

## Docs

Code is the source of truth. CONTEXT.md shrinks to a glossary of terms the code uses. PRODUCT.md and the V1 parts of AGENTS.md (SvelteKit, Parsers) get rewritten from V2 code at cutover. The privacy page changes in the same release as AI extraction.

## Open questions

None. Tax-kind research happens when the tax export is built.
