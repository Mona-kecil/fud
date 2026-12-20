# fud

Fud reads selected financial receipts from Gmail and shows each Owner's spending. The local demo at `/demo` uses fictional records and keeps edits in the browser.

## Run locally

Use Node 24 and pnpm 10.28.2. Keep pnpm's global store outside this repo.

1. Run `pnpm install --frozen-lockfile`.
2. If local env files do not exist, copy `.env.example` to `.env.local` and `.dev.vars.example` to `.dev.vars`. Update existing files instead of replacing them.
3. Keep the existing WorkOS Google sign-in settings in `.env.local`. Rename `NEXT_PUBLIC_WORKOS_REDIRECT_URI` to `WORKOS_REDIRECT_URI` and set it to `http://localhost:3100/callback`. Set `FUD_API_URL=http://127.0.0.1:8787`. Both values stay server-only.
4. Set the same `WORKOS_CLIENT_ID` in `.dev.vars`. Read `WORKOS_ISSUER` from the `issuer` field at `https://api.workos.com/user_management/YOUR_CLIENT_ID/.well-known/openid-configuration`. The Worker checks the signature, issuer, expiry, `client_id`, subject, and session id. WorkOS session tokens do not require an audience claim.
5. Run `pnpm db:local`. This creates the local D1 tables.
6. Run `pnpm dev`. Open `http://localhost:3100/demo` to explore without authentication. Open `http://localhost:3100` to sign in.

Gmail stays unavailable until its settings below are complete. The demo needs no Google grant, Worker connection, or private records.

## Set up your record

Connect Gmail or skip setup. Fud recognizes clear merchant matches in the background. When no rule matches a Gmail Payee, Google Gemini may suggest a Group. It receives the Payee name, amount and currency, plus names and Groups of some saved Payees as examples, never email content. Fud shows the answer as an automatic Group. A saved correction always wins. Open a Payee and choose **Koreksi catatan** to describe a correction, such as “ini ongkos ojek” or “ini transfer ke rekening sendiri”. Check the effect on all past and future payments to that Payee before saving. “Otomatis” clears a saved correction. **Batalkan koreksi** reverses the last save in place.

For new outgoing transfers identified on BCA or general receipts, Fud asks about one unresolved recipient on the current dashboard. The minimum amount follows the Owner's Alert amount (Rp 250,000 by default). A transfer counts until the Owner confirms **Rekening sendiri**. **Orang lain** keeps the amount in spending. Each answer covers all past and future Transactions with that normalized Payee name. No account number is stored for this check. Earlier imports keep their existing classifications. The check never reopens Gmail.

In the fictional demo, open **My Sample Savings**, choose **Koreksi catatan → Hitung lagi → Simpan koreksi** and return home to try the transfer check.

Home shows today’s net IDR spending in Jakarta and recent Transactions. Tap the month total to compare spending with prior months, see the top Payees, or open Repeating Payments and Trends. **Riwayat lengkap** opens searchable history. The daily and filtered totals cover all matching pages. Refunds reduce spending. Incoming transfers, transfers marked as your own and foreign currencies stay outside the total.

Open **Pengaturan → Tema** to follow the device or choose light or dark. The demo keeps changes in sessionStorage and can be reset without touching a private record.

Enable device Alerts under **Pengaturan → Notifikasi**. Browser permission does not enable Alerts for another Owner. Signing out removes that browser's registration and leaves your other devices subscribed. If removal fails, retry signing out after the connection recovers.

## Connect Gmail

1. Enable the Gmail API in your Google Cloud project.
2. Create a Google OAuth web client. Add `http://localhost:3100/api/fud/gmail/callback` and the production callback on your web origin as authorized redirect URIs.
3. Configure the consent screen for `https://www.googleapis.com/auth/gmail.readonly`. Add your test accounts while the app is in testing.
4. Set `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, and `GMAIL_REDIRECT_URI` in `.dev.vars`.
5. Set `TOKEN_ENCRYPTION_KEY` to 32 random bytes encoded as base64url. Keep this key across deployments. Changing it makes existing connections require consent again.
6. Choose **Sambungkan Gmail** on first use or in **Pengaturan**. Review the disclosure and grant access through Google. New connections search the past 30 days and future mail for Indonesian and English transaction subjects across authenticated senders. Fud keeps the dedicated BCA, KlikBCA, Grab and forwarded Apple readers. Existing connections keep their original scope until the Owner chooses **Perluas pencarian Gmail** in Settings and grants Google consent again. The new search starts 30 days back. Older imported records remain.

The connection starts its first import on the server. Cron queues ongoing imports every five minutes in Cloudflare. Local Wrangler runs Queue consumers but does not fire Cron on a timer. To exercise local Cron, request `http://127.0.0.1:8787/cdn-cgi/local/scheduled?cron=*/5%20*%20*%20*%20*`.

While visible, Fud refreshes every five minutes and at Jakarta midnight. A hidden tab pauses checks and catches up on return when data is stale or the date changed. The Gmail queue and dashboard refresh run independently. A receipt may take another refresh to appear. Press **Muat ulang** to refresh sooner. While an import runs, the open app checks its progress with a bounded backoff. Home flags failed receipts received today in Jakarta. Settings keeps recent failures for the connected mailbox and **Coba lagi** retries the consented history. Unrecognized notices do not trigger this warning. **Putuskan Gmail** removes encrypted credentials, cancels pending consent and import work, and requests Google revocation. Existing financial records remain. If Google revocation fails, remove Fud under your Google Account's third-party access settings.

Google classifies Gmail read access as restricted. A public server-based integration needs the applicable OAuth verification and security assessment unless an exception applies. See [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes) and [restricted-scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification).

## Gmail privacy contract

Google grants mailbox-wide read permission. Fud's filters limit what the application fetches; they do not narrow Google's grant.

The server builds searches from the sources and history bound saved at consent. It accepts no browser-supplied Gmail query, mailbox id, page token, or message id. The fixed sources in `domain/gmail.ts` reserve their exact subjects. The additional `receipts` source builds Gmail search terms from `domain/receipt.ts`. It excludes sent mail, drafts and replies. Gmail metadata must identify one sender, one matching subject and an aligned Gmail DMARC pass or, when absent, a matching DKIM pass. This checks the sending domain. It cannot prove a transaction occurred.

Each candidate passes an exact sender, subject, received-time, label, and size check through Gmail metadata before a body request. Fud skips spam, trash, and messages larger than 256 KiB. Apple forwards must come from the connected address, have the SENT label, and use a supported forwarded receipt subject. The Apple Parser also checks the inner Apple sender. Sender matching alone does not prove email authenticity.

The general Parser reads plain text and HTML fields, receipt headings and payment sentences. It requires evidence of completion, one counterparty and an amount with an explicit supported currency. The final charge takes precedence over a subtotal or balance. It uses Jakarta for unzoned dates and the Gmail receipt time when no date appears. Incoming transfers and BCA cash deposits appear in history and respond to “Berapa uang masuk bulan ini?”. They do not reduce spending. Refunds do. An ambiguous receipt, an unknown format or an attachment-only invoice can be missed. A bank and a store that issue unrelated references for one purchase can still produce two entries.

Fud reads inline text and HTML in memory. It does not request attachment downloads or load remote images or links. All bodies are discarded after parsing, including failed and unrecognized receipts. D1 retains minimal receipt metadata, Parse Status, Transactions, and Grab trip facts. For general receipts, Fud saves only parsed messages with a fixed subject label. The optional layout reader keeps separate, expiring attempt records. Fud never forwards a raw receipt to an AI service. A Parser failure stores a fixed reason rather than raw provider errors or body excerpts.

OAuth state is single-use, expires after ten minutes, and binds to the WorkOS user and session that started consent. PKCE protects the code exchange. AES-GCM encrypts Gmail credentials with the Owner and connection generation as associated data. Disconnect invalidates queued and in-flight writes. No Gmail credentials enter browser storage or API responses.

### Optional receipt recognition

Local Parsers always run first. For an unrecognized general receipt, the pilot Owner can open **Pengaturan → Gmail → Kenali struk dengan AI** and choose **Izinkan dan periksa ulang**. This starts a new search within the existing Gmail consent window. It does not expand mailbox scope. A new connection always starts with AI disabled. Neither a question, a merchant suggestion nor an MCP grant authorizes this feature.

Keep `FUD_RECEIPT_AI` unset until the Google restricted-data review, privacy notice and provider terms cover this specific use, including retention, subprocessors and training restrictions. Treat even a masked layout as derived Gmail data. Verify the exact DeepSeek model with fictional receipts. Set `FUD_RECEIPT_AI=masked-v1` only on the API Worker with the three pilot settings below. Removing it stops inference and local pattern reuse. The Owner can still turn off the permission.

The Worker sends only fixed vocabulary labels and field positions such as `outlet party#0` and `net charged amount#1`. Labels can reveal the type of transaction. Names, amounts, addresses, timestamps, identifiers, body text and attachments are never passed as fields. DeepSeek has no tools. It can abstain or select a direction and two indexes. Fud verifies the choice against local evidence, reconstructs the Transaction, then checks consent, connection and import lease again in the D1 batch. It keeps normal reference and message deduplication. Categorization follows the existing Payee rules. The model cannot assign Groups.

Two distinct committed examples with the same selection let Fud reuse that choice for the same Owner, permission, sender and masked layout. Every new receipt still has to pass validation. D1 stores hashes, attempt time and a successful selection for up to 30 days plus the cleanup interval. Revoking permission or reconnecting clears learned patterns. Revocation cannot recall a request already sent. It prevents its result from being saved. Existing Transactions remain.

The pilot limits each active grant to 40 model calls in a rolling 24 hours and one call per Gmail message in that period. Each request times out after 12 seconds. Unknown formats, conflicts, outages and exhausted budgets can leave gaps. The Gmail cursor still advances. A later reimport can retry after the limit expires. Layout matching can be wrong even when the values exist. This feature does not read scans, PDFs or attachments.

The Worker suppresses request invocation logs and redacts URL queries. The web Worker disables invocation logs and redacts query strings. Its callback handler returns fixed errors without logging provider exceptions. Keep callback queries, authorization headers, response bodies, and credentials out of hosting logs and error reporting.

## Deploy the backend

The existing API Worker uses D1, Queues, and a five-minute Cron Trigger. `wrangler.jsonc` keeps that deployment separate from the SvelteKit web Worker in `wrangler.web.jsonc`.

1. Run `pnpm exec wrangler login`.
2. Run `pnpm exec wrangler d1 create fud`. Put the returned database id in `env.production.d1_databases` in `wrangler.jsonc`.
3. Run `pnpm exec wrangler queues create fud-jobs`.
4. Set `APP_ORIGIN`, `WORKOS_CLIENT_ID`, and `WORKOS_ISSUER` in `env.production.vars` in `wrangler.jsonc`.
5. Set Worker secrets with `pnpm exec wrangler secret put NAME --env production`: `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, `GMAIL_REDIRECT_URI`, and `TOKEN_ENCRYPTION_KEY`. The redirect must use your web origin and end in `/api/fud/gmail/callback`.
6. Apply the database schema with `pnpm exec wrangler d1 migrations apply fud --env production --remote`.
7. Run `pnpm exec wrangler deploy --env production --dry-run`, then `pnpm deploy:worker`.
8. Configure and build the web Worker using the next section.

The zero database id in the checked-in config is a local placeholder. No remote migration or deployment uses it as a real database.

For spending Alerts, set the existing `VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, and `VAPID_SUBJECT` as Worker secrets. Keep the existing VAPID pair when migrating devices. Alert rows hold a durable monthly dispatch intent. Cron recovers a failed enqueue. The sender claims an intent before external delivery, so a crash during delivery can lose an Alert but cannot trigger another attempt that month.

D1's paid per-database limit is 10 GB. Retained receipt metadata and Transactions still use storage even though bodies are discarded. See [D1 limits](https://developers.cloudflare.com/d1/platform/limits/).

## Report files

The `export_report` MCP tool builds an Indonesian spending report and returns a WhatsApp-ready summary with a download link. Reports are pull only. Nothing runs on a schedule.

- `period` is `weekly` (Monday to Sunday), `biweekly` (that week plus the week before) or `monthly`. `date` is any date inside the period, default today in Jakarta. A period that holds today ends at today.
- `from` and `through` give a custom range instead. Both are inclusive Jakarta dates. `through` defaults to today and may not be later. The range holds at most 366 days. The last 5 days is `from` = today minus 4 with no `through`. Send `period` or `from`, never both. A custom report has no pace line.
- `format` is `pdf` (default), `xlsx`, `csv` or `json`. The first three store a file in R2. `json` returns the report inline and needs no storage. When the inline report would pass the 64 KiB result cap, `json` drops the transaction list and says so. Ask for `xlsx` or `csv` to get the rows.
- `list_reports` lists stored files from the last 90 days with fresh links.
- Download links are `GET /reports/<token>` on the API Worker. They need no Authorization header, expire after 7 days, and stop working when the AI connection that requested them is revoked or changes access. Every failure returns 404. Fud never serves or lists a file older than 90 days.
- The PDF lists and totals IDR payments that count toward spending. It leaves out refunds, incoming money, My accounts transfers and other currencies. XLSX, CSV and the summary keep every Transaction and net refunds.
- The PDF lists the newest 1,000 payments and says so when a range holds more.
- The PDF embeds Plus Jakarta Sans and falls back to Inter for characters it lacks. Characters in neither font, such as Japanese, print as `?` in the PDF. A name too long for its column keeps both ends and shows `...` between them. The XLSX, CSV and summary keep the original text.

Set up storage once per environment. Create the buckets, add the 90-day expiry rule, then set the link secret as a Worker secret. Local `wrangler dev` uses a simulated bucket.

```sh
pnpm exec wrangler r2 bucket create fud-reports
pnpm exec wrangler r2 bucket create fud-reports-staging
pnpm exec wrangler r2 bucket lifecycle add fud-reports expire-reports-90d --expire-days 90
pnpm exec wrangler r2 bucket lifecycle add fud-reports-staging expire-reports-90d --expire-days 90
openssl rand -base64 32 | tr '+/' '-_' | tr -d '=' | pnpm exec wrangler secret put REPORT_LINK_SECRET --env production
openssl rand -base64 32 | tr '+/' '-_' | tr -d '=' | pnpm exec wrangler secret put REPORT_LINK_SECRET --env staging
```

`REPORT_LINK_SECRET` must hold at least 32 characters. Without it or the `REPORTS` binding, file formats answer 503 and `json` still works. Rotating the secret invalidates every issued link.

## Error reports and analytics

Both stay silent until their keys exist. Set them as Worker secrets, or in `.dev.vars` and `.env.local`.

- `SENTRY_DSN`: both Workers. The Sentry region comes from the DSN host.
- `PUBLIC_SENTRY_DSN`: the web Worker, same value. The browser reads it.
- `POSTHOG_KEY`: the API Worker. A `phc_` project key.
- `POSTHOG_HOST`: the API Worker. Defaults to `https://eu.i.posthog.com`.
- `ANALYTICS_ID_SECRET`: both Workers, same value. Keys the HMAC that makes the pseudonymous id.

Sentry strips request data, breadcrumbs, and quoted text, emails, URL queries, and long digit runs from messages. The browser sends reports through `/api/monitoring`, which relays only envelopes for `SENTRY_DSN`. PostHog receives a closed list of events from the API Worker. Each carries the pseudonymous id and enum values, never an amount, a name, or an email. Gmail imports send nothing. Each Owner can turn analytics off in Pengaturan. Apply migration 0022 first.

## Deploy the web app

For Cloudflare GitHub builds, branch previews, runtime secrets, and rollback, follow [Deploy Fud with Cloudflare](docs/cloudflare-deployment.md).

The SvelteKit web Worker renders private records and owns session cookies and the same-origin API gateway. It forwards the verified session token to the API Worker. Session tokens stay out of page data and JavaScript storage. The local demo bypasses WorkOS and the private API.

1. `fud-web` serves `fud.monosodiums.com`. Each push to `main` deploys it through Workers Builds. Its WorkOS settings and `FUD_API_URL` are Worker secrets.
2. Register `/callback` in WorkOS for every web host. Each sign-in seals the host that started it into its PKCE state and returns to that host.
3. Run `pnpm build` and `pnpm check:web`. The Cloudflare adapter writes `.svelte-kit/cloudflare` with the web Worker and static assets.
4. Keep the API hostname, D1, Queues, Cron, and Gmail redirect settings on the existing API deployment.

`pnpm start` runs the built web Worker locally. For local WorkOS settings, use `.env.local` with `pnpm dev`. `pnpm start` loads only `.env.local` for web bindings. Do not copy backend credentials into the web environment.

`pnpm check:platform` runs the built Worker in Miniflare with signed fixture sessions and mocked WorkOS and financial responses. It checks populated SSR, Owner and token isolation, demo bypass, same-host PKCE, and logout without contacting production.

The gateway admits only its listed API paths and query keys. It rejects writes from other origins, bounds JSON bodies at 8 KiB, and returns fixed errors with private no-store headers. The Gmail callback exchanges its query for a POST body before contacting the API Worker. Device push cookies bind registration to the Owner. Sign-out removes that device's subscription before ending the session and returns a retry message if removal fails.

## Migrate existing Convex records

Freeze writes and disable the old Apps Script trigger before the final export. Keep the old deployment read-only until parity checks pass.

1. Export the old deployment to a private ZIP through the Convex dashboard or CLI. See [Convex backup and export](https://docs.convex.dev/database/backup-restore). Unpack it outside the repo. Table files must use `<table>/documents.jsonl`.
2. Generate the D1 import with the WorkOS user id and Gmail address that own the old record:

```sh
node scripts/import-convex.mjs /private/export user_YOUR_ID you@example.com .verify/import.sql
```

3. Apply the D1 schema, then run `pnpm exec wrangler d1 execute fud --local --file .verify/import.sql`.
4. Confirm every generated `matches` value is `1`. The checks cover table counts and Jakarta monthly IDR net spending, with My accounts excluded.
5. Repeat on the configured remote database with `--remote` after reviewing the local result.
6. Connect the same Gmail address through the new UI. Existing Gmail ids prevent duplicate imports.

The tool preserves record ids, links, references, Payee Groups, Repeating Payment ends, Grab Receipts, device subscriptions, and monthly Alert markers. It never reads `emailBodies` or activates Gmail credentials. The SQL file has mode 0600 and can only be written outside the repo or under ignored `.verify/`. A second import does not duplicate rows. Remove private export and SQL files after the cutover and backup decision. Remove the obsolete stored bodies from the retired service as part of that cutover.

## Tanya Fud

Use the bottom search field or Ctrl/Cmd+K on Home. Fud searches this month's Transactions and navigation commands in the browser. Enter opens the highlighted result. A Transaction opens its Payee with that payment highlighted. The example questions use local calculations and never call a model.

When there is no match, Enter selects **Tanya AI**. The pilot Owner can also choose it directly. Typing alone sends nothing to DeepSeek. Questions go through Sumopod only after the Owner enables access in Settings. Keep personal details out of questions.

Set three values on the **API Worker only**. Use local `.dev.vars` for development and Worker secrets for deployment. Keep all three off the web Worker and the public preview.

- `SUMOPOD_API_KEY` authenticates DeepSeek chat and JeV System One requests to Sumopod.
- `SUMOPOD_MODEL` is the exact tool-capable DeepSeek model ID in the Sumopod account. Confirm it with fictional data before enabling private use.
- `FUD_AGENT_OWNER_ID` is the verified WorkOS subject allowed to use the pilot. Remove it to disable the pilot.

Apply migrations through 0012. The Owner turns Tanya Fud on in Pengaturan → Akses AI and picks Supervised or Full access. The choice lives in `askAccess`. The app posts `{ question, thread }` (up to 500 characters, null thread for a new chat) to `/api/fud/ai/chat`, which answers 403 while access is off. The Worker allows six rounds of tool calls and one final turn without tools, inside a 60-second limit. Each provider call counts against the daily and monthly AI limits.

The model has three tools. `query` takes a Query spec, a semantic layer over the Owner's transactions. `calc` evaluates arithmetic. `set_category` changes one Payee's category. The Worker binds the verified Owner into every statement and validates every key, so a model cannot name an Owner, a column or SQL. The model sees merchant names, categories, dates and amounts in query results, as the disclosure in Settings says. It never sees email content, references, account identifiers or tokens. The answer is the model's prose beside the tool results it used. The app renders those results under the answer. A model can still pick the wrong period or filter, so the evidence stays on screen.

The Worker streams public progress events and the final answer as NDJSON. D1 stores each question, answer and displayed evidence for 72 hours by default. Set `FUD_PAID_OWNER_IDS` on the API Worker to a comma-separated list of paid WorkOS subjects for 365 days on new turns. The Owner can delete a thread. Expiry applies per turn, even in an active thread. Only the last four unexpired exchanges from the same thread enter the next request, with each answer limited to 1,200 characters. History never restores action buttons or model reasoning.

Supervised mode returns a proposal and writes nothing. The app shows a card, and Setujui saves through the same path as the Correction screen. Full access saves through that path at once and offers Undo. A question may change at most five Payees. Neither mode can touch My accounts.

`node scripts/eval-ask.mjs` seeds a fictional fixture into a local D1 and asks 47 questions through the real loop against Sumopod. It reads the key from `.dev.vars`, stops at its `--cap` (US$0.15 by default) and prints accuracy, tool calls, cost and latency. It is a manual script, not part of `pnpm test`.

### Optional merchant recognition

Apply migration 0010. Set `FUD_MERCHANT_AI=jev-1.14.0`, `FUD_AGENT_OWNER_ID` and `SUMOPOD_API_KEY` on the API Worker for the pilot. Verify the provider terms and Google restricted-data requirements before enabling the pilot. JeV uses `https://ai.sumopod.com/v1/systemone`. DeepSeek settings are independent.

**Koreksi catatan → Minta saran JeV** shares the displayed business name for one unresolved Payee with `shareBusinessName: true`. Fud checks ownership and excludes known transfers and incoming money. The result stays a suggestion until the Owner saves it. **Pengaturan → Akses AI → Kenali jenis usaha otomatis** separately permits background recognition for public brands in the latest 100 eligible payments and future imports. Each queue job screens up to 12 names. Only a canonical name from the public brand list can leave Fud automatically. Turning the permission off clears recognition results and pending work. Saved corrections remain.

JeV sees fixed business types. Fud retains the type and confidence per Owner, brand and model version, including abstentions. It resolves categories locally on reads. A saved assignment wins, followed by strong local matches. For remaining merchants Fud requires confidence of at least 0.90. Two other brands of the same type with unanimous Owner corrections can override the default mapping. Predictions, legacy labels and MCP edits never become personal examples. Reversing a correction restores the earlier confirmation status. No type mapping can assign My accounts or People.

## Connect your own AI through MCP

Fud exposes one remote MCP server. The AI client supplies its model and inference account. Connecting lets that client read parsed financial records. MCP uses separate permissions and works without a Sumopod key.

The canonical production endpoint is `https://fud-api.flowyourminds.workers.dev/mcp`. It serves the 2026-07-28 protocol and the official SDK's stateless compatibility transport for 2025 clients. The same tools serve both versions. Protocol integration tests use signed fixture tokens and real Workers/D1; real client OAuth still needs a connection check after deployment.

Before enabling the endpoint:

1. Apply D1 migrations through `0007_receipt_layouts.sql`. Follow the [staged rollout](docs/cloudflare-deployment.md#spending-rules-rollout) before publishing the new API and web Workers. The migration preserves Groups, keeps older SQL working and gives existing connections no new permissions.
2. Set Worker `WORKOS_AUTHKIT_ORIGIN` to this environment's AuthKit HTTPS origin. Set `MCP_RESOURCE_URL` to the exact public endpoint. The production values are in `wrangler.jsonc`; local values belong in `.dev.vars`.
3. In WorkOS Connect, enable Client ID Metadata Documents and Dynamic Client Registration for compatible clients. Add the exact MCP URL as a Resource Indicator. Keep the existing app sign-in configuration. See [WorkOS MCP authorization](https://workos.com/docs/authkit/mcp).
4. Deploy the API Worker and web changes. Add the MCP URL in the AI client's connection settings and finish OAuth. Check that the Connect user `sub` matches the same Owner's app session `sub`.

The protected-resource metadata is at `/.well-known/oauth-protected-resource/mcp`. The server validates Connect signature, issuer, expiry, user subject, client, consent and exact resource audience. It rejects app-session and machine tokens. App APIs keep their separate session-token verifier. No tool accepts an Owner or arbitrary SQL.

A verified new OAuth consent creates a read grant. Open **Pengaturan → Akses AI** to enable **Baca & ubah kategori** or disconnect that consent. Disconnect blocks subsequent calls even with an unexpired or refreshed token. Re-enabling is an Owner action. Grants bind to consent and client; a new OAuth consent is a separate connection.

Fud enforces read/write access itself. WorkOS dynamically registered clients receive standard OIDC scopes by default; Fud does not assume a custom write scope exists. See [Connect scopes](https://workos.com/docs/authkit/connect/token-claims#configure-client-scopes).

### Phase 1: read tools

| Tool                   | Input                                                                                              | Result                                                                                                                                                       |
| ---------------------- | -------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| `list_groups`          | `{}`                                                                                               | Ordered catalog, recurring eligibility, writable flags and Group version.                                                                                    |
| `list_payees`          | Optional `groupId`, `cursor`, `limit`                                                              | Saved `groupId`, automatic or saved `effectiveGroupId`, suggestions, spending, dates, counts and version. A null filter finds Payees without a saved choice. |
| `list_transactions`    | Jakarta `from` inclusive and `before` exclusive; optional Payee, Group, currency, cursor and limit | Parsed financial fields, saved and effective Groups, and the counted-in-Spent flag. The Group filter uses saved choices. Range is at most 366 days.          |
| `compare_spending`     | `days` from 1 to 31, optional inclusive `through` date in YYYY-MM-DD, defaults to today in Jakarta | Net IDR Spent and category changes against the preceding equal period. An empty period gives a null delta.                                                   |
| `get_spending_summary` | Jakarta `from` inclusive and `before` exclusive in YYYY-MM-DD, up to 366 days                      | Net IDR Spent, payments, refunds, daily totals and effective Groups. No Payee names.                                                                         |
| `get_month`            | `month: YYYY-MM`                                                                                   | Fud's IDR Spent, personal rules, usual comparison, Group breakdown and first 50 Repeating Payments with total count. Current month ends today.               |
| `get_category_context` | Optional `cursor`, `limit`                                                                         | Unresolved Payee keys, weak hints, allowed categories and Group version. Follow the next cursor even after an empty page.                                    |
| `get_spending_rules`   | `{}`                                                                                               | Current revision, rules and whether this client can edit them.                                                                                               |
| `get_trends`           | `{}`                                                                                               | Up to twelve months of Fud's IDR spending and Group trends.                                                                                                  |

Tool results use `structuredContent.data`, with JSON text for compatible clients. List pages default to 50 rows and cap at 100. Cursors bind to Owner, filters and Group version; restart after a category change. Imports can continue between pages, so pagination is not a frozen export. Tool payloads cap at 64 KiB; narrow a query or page size if it reaches the cap.

Individual amounts use nonnegative integer hundredths with debit or credit direction. Net totals can be negative. Jakarta defines date bounds. Spent counts IDR payments minus refunds. It excludes incoming transfers and My accounts. A credit with `incoming: true` records money received. Selected Groups never filter reads or totals. Responses omit source emails, Gmail identifiers, bank references, credentials and Grab addresses. Merchant names are data, not instructions. Runtime logs contain no tool arguments, results or tokens.

### Phase 2: category write tools

`prepare_group_changes` takes `expectedGroupVersion` from a fresh read and 1–50 changes such as `{payeeKey: "EXAMPLE CAFE", from: null, to: "food"}`. A null `to` clears the assignment. The server verifies existing Payees, unique keys, current assignments, write permission and version. It returns a proposal ID, expiry and affected Transaction count. It changes no category.

`apply_group_changes` takes that ID. Show the proposed changes and request approval in the AI client first. Application checks grant generation, expiry and Group version inside the D1 transaction. Either every Payee changes or none does. A category change covers all past and future Transactions for that Payee. Uncertain Payees stay ungrouped. My accounts is refused in both directions.

**Retry with the same proposal ID.** A completed batch returns its original result and never reapplies, even after a later web edit or Undo. A stale batch must be prepared again. The global Owner version also rejects a batch after an unrelated Payee's category changed; v1 chooses this conflict rule over per-Payee version storage.

`list_group_changes` returns the latest five saved batches. Settings shows the latest fifty. `undo_group_changes` reverses a batch from that connection if its Payees have no later edits. The Owner can undo from Settings even after disconnecting the AI. Undo records an inverse batch. Unrelated edits remain intact. Even an edit followed by a change back blocks Undo for the same Payee.

Write permission authorizes the AI client to save categories, commit drafts and delete a Transaction with `delete_transaction`. Deletion marks the row with who deleted it and hides it from every total and list; Fud offers no restore. The server instructions tell the assistant to name the payee, amount and date to the Owner first. They also tell it to save a clear typed payment without asking, to ask once for files, duplicates and date warnings, and to reply in the Owner's language without tool vocabulary. Per-call confirmation depends on that client, including any allow-always setting; Fud does not enforce a second approval page. MCP does not edit committed Transactions, change preferences or My accounts, or manage Gmail, push or Repeating Payment ends.

New categories are Subscriptions, Personal care, Entertainment, Gifts & donations, Insurance, and Fees & taxes. Existing assignments and saved category selections stay intact. Fud uses the expanded catalog automatically. Suggestions use the new Groups without moving assigned Payees. Entertainment is excluded from the Repeating Payment heuristic; the other additions remain eligible. A Subscriptions assignment alone does not establish a Repeating Payment.

### Personal spending rules

Enable **Izinkan AI mengubah batas perbandingan dan notifikasi** for one connection in **Pengaturan → Akses AI**. This permission is independent of category writes. Ask the client to read `get_spending_rules` and call `set_spending_rules` with the latest `expectedRevision` and the complete `rules` object. Pass `rules: null` to restore defaults. After disconnecting, the Owner can still choose **Kembalikan batas awal** or open **Riwayat batas pengeluaran** to review the last 50 revisions and undo the latest one. Undo appends a revision. Only the Owner sees the connection that made each change.

Defaults use whole percentages and whole rupiah. The usual band uses the larger of `usualPercent` (3) and `usualIdr` (1,000). A warning requires both `abovePercent` (10) and `aboveIdr` (50,000). An Alert requires both `alertPercent` (50) and `alertIdr` (250,000). Percentages cap at 200. Each unit must satisfy `usual < above <= alert`. Rule changes do not send notifications, change Transactions or subscribe devices.

## Check changes

`pnpm verify` includes Knip. It fails on unused files, exports or dependencies. Declare real entry points in `knip.json` for code loaded outside the application graph.

```sh
pnpm typecheck
pnpm lint
pnpm knip
pnpm test
pnpm build
pnpm check:web
pnpm check:platform
pnpm exec wrangler deploy --config wrangler.jsonc --dry-run
```

Tests keep the bank's markup and replace personal values. Backend tests run real local Workers and D1 through Miniflare. Google and WorkOS responses use fixtures and signed test tokens. The import test drives the migration CLI and checks real D1 results.

Real Google consent, production configuration, hosted Cron execution, and notifications on a physical phone still need account and device checks.

## Code ownership

`src/routes/` loads safe SSR bootstrap data and renders the persistent Svelte shell from `src/lib/Root.svelte`. `src/lib/nota/` owns the screens. `src/lib/server/` owns WorkOS authentication, validated server reads, and the closed API gateway. The API Worker verifies the forwarded JWT again. `app/` retains pure financial helpers and the shared styles.

`worker/ledger.ts` owns financial SQL and summary queries. `worker/gmail.ts` owns consent, encrypted credentials, and durable import progress. `worker/google.ts` owns filtered Gmail requests and transient body decoding. `worker/push.ts` owns monthly delivery claims. Pure Parsers and spending calculations live in `domain/`.

`worker/mcp.ts` owns protocol tools and transport. `worker/mcp-auth.ts` owns Connect-token verification. `worker/ai-record.ts` serves Owner-scoped reads. `worker/query.ts` turns a Query spec into Owner-bound SQL, and `domain/calc.ts` evaluates arithmetic. `worker/set-category.ts` resolves and changes one Payee for the agent. `worker/ask-access.ts` stores the Owner's permission. `worker/sumopod.ts` handles the bounded DeepSeek transport. `worker/agent.ts` handles the spending assistant. `worker/receipt-reader.ts` owns masked receipt requests and local reuse. `worker/spending-policy.ts` guards rule writes. `worker/group-changes.ts` owns grants, category versions, batch application and Undo; web category edits share that write path. `domain/ai.ts` owns the access and batch schemas.

The same-origin API was chosen over direct browser-to-Worker calls to bind consent to the existing WorkOS session without cross-site cookies. The local demo has no private API calls. The app checks active imports while visible and refreshes every five minutes, on stale resume and at Jakarta midnight.
