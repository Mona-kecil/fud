# fud V2: MCP (draft for step 4)

An AI client works on one Owner's record through MCP. The client's model reads merchant names and notes that strangers wrote, so a tool must stay safe when that model is fooled.

## Door

- `door.ts` verifies the WorkOS Connect token as V1 does: RS256, issuer, the MCP audience, `exp`, `sub`, `client_id`, `sid`, and not the web app's own client. A web session token fails here.
- It sets `CurrentOwner` and `CurrentGrant { consentId, clientId, generation, access }`. The first call of a consent adds a grant: `write` when the token carries `fud:write`, else `read`. A later token never raises a grant the Owner lowered.
- Every call reads the grant. A revoked grant, or one whose client differs, gets 403. The commit guard checks consent, client, generation and `write`, so a write in flight dies when the Owner turns access off and on again.
- Tools that write, or that spend Gmail or Gemini calls, check for `write` first, before any outside call.

## Transport

`createMcpHandler` from the official SDK, as in V1. It keeps no session, so any Worker instance can answer any call. Effect's server keeps sessions in memory and would lose them. Revision 2026-07-28 leads. Shown on 2026-12-22 with SDK 2.4.0 and two instances taking turns: it answers 2026-07-28, 2025-11-25 and 2025-06-18; takes an Effect Schema through `toStandardSchemaV1(toStandardJSONSchemaV1(s))`; answers a wrong `Mcp-Name` with 400 and -32020, a bad argument with `isError`, and GET with 405. It sends `ttlMs: 0` and `private` until `cacheHints` says otherwise. Its schemas allow unknown arguments by default. fud refuses them, so a misspelt filter fails instead of being ignored.

- The tool list is the same for every grant and in a fixed order, so it may be cached as `public`. A read grant that calls a write tool gets a plain refusal.
- A bad header or malformed request is a protocol error. A bad argument or a broken rule is `isError` text that says what to do, with no `structuredContent`.
- Calls are rate limited with Cloudflare's binding, by Owner and client, over 60 seconds. It costs no D1 statement and counts per location, so it is a brake and not a quota. The docs name no plan for it, and a forum answer says the free plan has it. The first deploy settles that.
- **Connecting takes under a second*.** OpenCode waits two seconds for a server, then starts without it, and a model without tools guesses. So `server/discover` and `tools/list` read nothing from D1 past the token check, and load no code they do not use.

## Rules in `planCommit`

For everyone, since these rows are never right:

- an amount is above zero
- `payeeKey` is the key of `counterparty`
- a row is posted exactly when it has no pending reason
- a posted foreign row has a rupiah amount, and a rupiah row has none. Confirming a foreign draft with no rate makes it `pending: fx`. Changing the money or the date drops an old rate

For an agent, checked from the actor, so no tool can forget:

- It writes sources, transactions, payees and categories. Not settings, tax years, balances, accounts or dismissals. A new sender would open more of the Owner's mail, and undo cannot unread it.
- **No edit moves existing money across the `internal` line.** The test is the category a row ends up with, from its own override or its payee, before and after, for every live row and payee the commit touches. This covers a new override, a cleared one, a rename, a merge and an undo. `load` therefore brings every category and the payees on both sides of each row. An agent cannot create, rename, archive or change an `internal` category.
- It never sets a tax kind. The Owner maps, fud sums.
- On a posted row read from email it changes only category, note and account, and may delete it. Amount, date, direction and name are the bank's. On a pending, typed, uploaded or CSV row it may change those too.
- One commit deletes at most 10 rows.
- It undoes only its own changes.

A broken rule fails with `NotAllowed`, which names the rule, says to do it in fud, and says to write nothing in its place. In the eval's first runs, a model that could not mark a transfer as an own-account move wrote a note on the row instead, 3 times in 14.

**Locked years.** A payee or category edit moves the totals of a locked year today. Locking must store the filed summary, as the spec says, before any tool exports a locked year. That lands in part (d).

## Tools

Money goes in and out as plain decimal text in whole units, `"197000"` or `"12.99"`. `"1.500"` is refused, since it can mean two amounts. Dates are local dates in the Owner's zone, every range includes both ends and spans at most 366 days.

| Tool | Does |
| --- | --- |
| `get_overview` | today and zone; in, out, refunds, net, own-account moves and uncategorized for a period, with top categories; counts that need the Owner |
| `get_totals` | the same figures by day, month, category or payee, with uncategorized rows in the sum and named, and one grand total, so the model adds nothing itself |
| `list_transactions` | filter by range, category, payee, status, text; a pending row says why and names the row it may repeat |
| `list_payees` | payees with category and suggestion; filter to those without one |
| `list_categories` | categories and accounts, with ids |
| `get_repeating` | repeating series |
| `add_payments` | 1–20 typed payments |
| `edit_transactions`, `delete_transactions` | up to 50 edits; up to 10 deletes |
| `answer_pending` | confirm or drop a draft; say whether a look-alike is the same payment |
| `set_payee_categories` | up to 50 payees; covers all their history |
| `manage_categories` | create, rename, archive |
| `list_changes`, `undo` | what changed; reverse this client's own change |
| `create_upload`, `import_csv` | a photo, voice note or PDF; CSV text |
| `list_unread`, `reread_email` | emails that gave no row; read one again |
| `export_report` | period or tax-year file |

One tool does one thing, so its schema has no variants that small models and Gemini's schema subset trip on. The eval decides which tools merge or go.

**Stale reads.** A list returns one number, `asOf`, the change it was read at. A write sends it back. `commit` already finds whether a later change touched a row. If one did, for a row the write names or merges with, nothing is written and the tool returns the current rows. This replaces a hash on every row, costs a few tokens per page, and makes a retry harmless.

**Typed payments.** All or nothing, pinned to `head`. A payment posts unless a live row has the same direction, money and local day. Then nothing is written and the tool returns that row, marked `justAdded` when this client added it in the last ten minutes, so a retry reads as done and not as a question. To add it anyway the client sends `notSameAs: [ids]`. A date in the future or more than 7 days back needs `confirmDate: true`. At most 5 rate lookups run per call; the rest wait as `pending: fx`.

**Undo.** Sent twice, it returns the first undo. It does not report a conflict with itself.

**Categories.** A label is unique among live categories, after trimming and case. Creating one that exists returns it.

**Change log.** Shows the actor, the time and the fields that changed, by name. A source shows only its kind and id.

**CSV.** Code reads every figure with its own strict parser. The client names the columns, date order and decimal mark. A figure that fits two readings is refused. Rows never link by themselves: a row that resembles another is `pending: duplicate`, the rest `pending: draft`. The source id is a hash of Owner, text and mapping, so a retry returns the first import. The reply gives counts and sums to show the Owner once.

**Uploads.** `create_upload` returns `/media/<token>`, good for one file and 15 minutes. The database keeps the token's hash and the grant's generation. The source id comes from the token, so a retry is safe and a new link reads the file afresh. The daily count of 100 goes up before Gemini is called. The link opens again only when the file was refused or Gemini was down. Items start `pending: draft`. A photo cannot be redacted before Gemini sees it, so code masks account numbers in the answer before it is stored. The free plan allows 10 ms of CPU. In local workerd, reading a file and encoding it with `Uint8Array.toBase64` took 6 ms for 2 MiB, 13 ms for 4 MiB and 30 ms for 10 MiB, by the clock and with test overhead. V1's way took 59, 136 and 321 ms. So use `toBase64`, start with a 2 MiB cap, and ask the client to send a smaller photo above it. If that is too tight, stream to Gemini's Files API and delete the file right after.

**Reread.** Needs a new edit, `set source.extraction`. It checks that the connected mailbox is the source's own. A source none of whose rows ever existed is recorded as if new. One that has or had rows, also through `alsoSourceIds`, changes nothing: the tool returns what differs.

**Output.** No subject, sender, reference or email text. Account numbers show four digits. Report links last 15 minutes, since `list_changes` or a merchant name can make a model pass one on; the client asks again for a new one. A result over 40 KiB is refused with a hint to narrow it, since OpenCode cuts the middle out of anything past about 50 KB and the model does not see the hole.

## Code mode (trial, asked for by the Owner)

A client's model writes one small program that calls several fud tools and returns only the answer. OpenCode already does this for every MCP server, with psychoscript, Anomaly's confined JavaScript interpreter. The trial puts psychoscript inside fud, as a tool `run_program`, so clients without code mode gain it too.

- **Reads only.** A program can call the read tools and nothing else. Writes stay separate tools, so a client can still show each one and ask the person.
- A program gets the same handlers, grant check and output rules as a direct call. It reaches no network, file or secret.
- At most 10 tool calls and 16 KiB of result per program. These numbers are ours.

Measured on 2026-12-22, psychoscript 0.20.0 in local workerd: 1 to 2 ms over an empty request for a comparison or a sum over 50 rows, 2 to 3 ms for 500. The first program in a new Worker took 46 ms by the clock, start included. The bundle is 207 KB zipped.

**The catch.** Its `timeoutMs` never fires in a Worker, where the clock stands still while code runs: `while (true) {}` ran until we killed it. On Cloudflare the 10 ms CPU limit should end it, and the client would then get a bare error. Before it ships: show what a deployed Worker does, and try it as a separate Worker behind a service binding, so a killed program takes nothing else with it. It is at 0.20 and changes weekly, so pin the version.

**The eval decides.** Same tasks, same model, three ways: OpenCode's code mode, plain tools, and fud's own. fud's stays only if it completes at least as many tasks and costs fewer tokens or less time than plain tools. When it stays, a client that has code mode should connect without it, or a program would run a program.

## Speed

`Store` gains `flows({ from, before, by })`: SQL joins the payee's category, keeps posted rows that count, groups only by what was asked, and returns sums and counts. A year by category is about 14 rows in place of 3,000. The contract test holds it equal to `core/flow.ts` over the rows, for each zone.

Text search first finds payees by key, then reads their rows by index, so every payee needs a row. Notes are searched only inside the range.

Indexes, each seen to change its plan in `EXPLAIN QUERY PLAN`: payee with `id`, pending rows only, rows by source, unread sources only.

## Goals

An agent reads far more than it writes, so reads must be cheap. Targets marked * are ours and open to challenge.

**Queries.** Three metrics, by kind of query. A list: rows read per row returned plus one. A sum or count: rows read, rows returned and CPU. A commit: statements and rows written, since D1's free plan allows 100,000 written rows a day against 5,000,000 read. A harness runs every `Store` query on made-up data: a small Owner, a large one (12,000 rows) and several at once, and prints the plan. We climb one change at a time, keep or revert. A contract test then holds each query to a row budget and refuses a full scan.
First finding, from the current schema in SQLite: a payee's page (`payeeKey = ?`, newest first, `LIMIT 51`) uses `transactions_occurred (ownerId, occurredAt, id)`, not `transactions_payee (ownerId, payeeKey, occurredAt)`, and walks all 12,000 rows to return 30. The payee index lacks `id`, which the order needs. Text search walks the whole history too.

**MCP standard.** Revision 2026-07-28, and 2025-11-25 and 2025-06-18 for clients that have not moved. That means: `server/discover`; `resultType`; `ttlMs` and `cacheScope` on `tools/list`, in a fixed order; `Mcp-Method` and `Mcp-Name` checks; bad input as `isError` text a model can act on; `structuredContent` that fits its `outputSchema`; a rate limit on calls, which the standard requires. No sessions, sampling, roots or logging.

**MCP efficiency.** An eval of about 30* tasks in Indonesian and English over a made-up record: look up, compare, record, correct, categorize, answer a duplicate, undo, handle a refusal, and resist a merchant name that gives orders. A task passes on the final record and the figures in the answer, checked by code, not on the path taken. One setup for now, by the Owner's choice: DeepSeek V4.1 Flash 1214 at low, in OpenCode, on OpenCode's free endpoint, with the Owner's DeepSeek account as the fallback. 30 tasks, 5 times each, 150 runs, 8 at once. Gemini Helium in Antigravity and Sonnet 5.6 in Claude Code come later, if wanted. Tokens fud adds are counted apart from OpenCode's own.

OpenCode gives the model one `execute` tool. The model writes code that searches for fud's tools and calls them. So a long tool list costs little there, and names and descriptions must be easy to search. Other clients still load the whole list.

It records completion, tokens (new, cached, output), calls, seconds and cost per task. Completion comes first: a change that lowers tokens and loses a task is reverted. A wrong figure stated as fact, or a write the person did not ask for, fails the whole run. A third* of the tasks stay held out until the end. While climbing we run the 20 tasks that are not held out.
Ideas to test, one at a time: fewer tools; shorter descriptions; list rows as columns plus arrays; short ids; asking for fields; an overview that answers the common question in one call.

**Screens** (step 5, recorded here): the last data shows at once on reopen; no layout shift (CLS 0); a response to every tap within 100 ms*; motion by the installed design-engineering skills, on transform and opacity only, and none where the person asked for reduced motion. Measured on a throttled phone profile in CI.

## Proof

- Properties: totals equal the sum of the listed rows; pages neither skip nor repeat; money text survives a round trip; masking; any argument gives a result or a typed error.
- Model, over real MCP calls on memory and D1: an Owner and two clients read, write, retry, lose replies, get lowered, revoked and restored. After each step: a read grant wrote nothing, no agent moved money across the `internal` line, no retry added a row, no Owner edit was overwritten unseen.
- Each rule is seen failing against a planted bug. The first bugs are the ones Gemini found: an override, a rename and an undo that cross the line, a foreign row posted with no rate, a negative amount.

## Parts

(0) Spike: transport and upload CPU done; the first deploy settles the rate limit. (a) Rules in `planCommit`; then `flows` and indexes; then door and reads. (b) Writes. (c) Uploads, CSV, reread. (d) Filed totals on lock, reports. (e) The code mode trial, once (a) gives it tools to call.
