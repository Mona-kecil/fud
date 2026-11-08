# fud

Fud reads selected financial receipts from Gmail and shows each Owner's spending. The public demo at `/demo` uses fictional records and keeps edits in the browser.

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

The first sign-in opens onboarding. Choose the Groups you want in category controls and a Big Payment threshold. Fud saves both under your Owner identity. Group choices never hide past Transactions or change Spent. The threshold changes the Everyday/Big Payment split across the current month, history, Trends, Payees, and Alerts.

Open **Atur Fud** to edit these settings. The demo keeps its changes in sessionStorage and can be reset without touching a private record.

Enable device Alerts under **Atur Fud → Notifikasi**. Browser permission does not enable Alerts for another Owner. Signing out removes that browser's registration and leaves your other devices subscribed. If removal fails, retry signing out after the connection recovers.

## Connect Gmail

1. Enable the Gmail API in your Google Cloud project.
2. Create a Google OAuth web client. Add `http://localhost:3100/api/fud/gmail/callback` and the production callback on your web origin as authorized redirect URIs.
3. Configure the consent screen for `https://www.googleapis.com/auth/gmail.readonly`. Add your test accounts while the app is in testing.
4. Set `GMAIL_CLIENT_ID`, `GMAIL_CLIENT_SECRET`, and `GMAIL_REDIRECT_URI` in `.dev.vars`.
5. Set `TOKEN_ENCRYPTION_KEY` to 32 random bytes encoded as base64url. Keep this key across deployments. Changing it makes existing connections require consent again.
6. Continue from onboarding or open **Email**. Select receipt sources and 30, 90, or 365 days of initial history, then connect Gmail through Google.

The connection starts its first import on the server. Cron queues ongoing imports every five minutes in Cloudflare. Local Wrangler runs Queue consumers but does not fire Cron on a timer. To exercise local Cron, request `http://127.0.0.1:8787/cdn-cgi/local/scheduled?cron=*/5%20*%20*%20*%20*`.

Press **Muat ulang** to read new records. **Impor sekarang** retries the consented history, including receipts that failed to parse. **Putuskan Gmail** removes encrypted credentials, cancels pending consent and import work, and requests Google revocation. Existing financial records remain. If Google revocation fails, remove Fud under your Google Account's third-party access settings.

Google classifies Gmail read access as restricted. A public server-based integration needs the applicable OAuth verification and security assessment unless an exception applies. See [Gmail scopes](https://developers.google.com/workspace/gmail/api/auth/scopes) and [restricted-scope verification](https://developers.google.com/identity/protocols/oauth2/production-readiness/restricted-scope-verification).

## Gmail privacy contract

Google grants mailbox-wide read permission. Fud's filters limit what the application fetches; they do not narrow Google's grant.

The server builds searches from the Owner's selected sources and history bound. It accepts no browser-supplied Gmail query, mailbox id, page token, or message id. Source definitions and supported subjects live in `domain/gmail.ts`, with subjects shared with the Parsers.

Each candidate passes an exact sender, subject, received-time, label, and size check through Gmail metadata before a body request. Fud skips spam, trash, and messages larger than 256 KiB. Apple forwards must come from the connected address, have the SENT label, and use a supported forwarded receipt subject. The Apple Parser also checks the inner Apple sender. Sender matching alone does not prove email authenticity.

Fud reads inline text and HTML in memory. It does not request attachment downloads or load remote images or links. All bodies are discarded after parsing, including failed and unrecognized receipts. D1 retains minimal receipt metadata, Parse Status, Transactions, and Grab trip facts. A Parser failure stores a fixed reason rather than raw provider errors or body excerpts.

OAuth state is single-use, expires after ten minutes, and binds to the WorkOS user and session that started consent. PKCE protects the code exchange. AES-GCM encrypts Gmail credentials with the Owner and connection generation as associated data. Disconnect invalidates queued and in-flight writes. No Gmail credentials enter browser storage or API responses.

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

## Deploy the web app

For Cloudflare GitHub builds, protected branch previews, and the hosting cutover, follow [Deploy Fud with Cloudflare](docs/cloudflare-deployment.md).

The SvelteKit web Worker renders private records and owns session cookies and the same-origin API gateway. It forwards the verified session token to the API Worker. Session tokens stay out of page data and JavaScript storage. The public demo bypasses WorkOS and the private API.

1. Keep `WORKOS_CLIENT_ID`, `WORKOS_API_KEY`, `WORKOS_COOKIE_PASSWORD`, `WORKOS_REDIRECT_URI`, and `FUD_API_URL` in the web environment. Configure the web runtime through Cloudflare after Preview Access is in place. Keep secrets out of build variables. Set `FUD_API_URL` to the existing API Worker origin. Keep the existing cookie password to preserve compatible sessions.
2. Set `WORKOS_REDIRECT_URI` to the canonical web origin plus `/callback`. Register `/callback` in WorkOS for every web host. Each sign-in seals the host that started it into its PKCE state and returns to that host.
3. Run `pnpm build` and `pnpm check:web`. The Cloudflare adapter writes `.svelte-kit/cloudflare` with the web Worker and static assets.
4. After reviewing the build and environment, deploy with `pnpm deploy:web`. This command verifies Preview Access before publishing. Configure the web hostname for this Worker. Keep the API hostname, D1, Queues, Cron, and Gmail redirect settings on the existing API deployment.
5. After the Cloudflare cutover passes existing-session, fresh-login, Gmail, and device checks, retire the previous Vercel Git deployment integration and its required branch check. Its Next.js preset cannot build this SvelteKit branch. Keep the previous deployment available until the rollback window ends.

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

## Connect your own AI through MCP

Fud exposes one remote MCP server. The AI client supplies its model and inference account. Connecting lets that client read parsed financial records. Fud makes no model calls and schedules no categorization.

The canonical production endpoint is `https://fud-api.flowyourminds.workers.dev/mcp`. It serves the 2026-07-28 protocol and the official SDK's stateless compatibility transport for 2025 clients. The same tools serve both versions. Protocol integration tests use signed fixture tokens and real Workers/D1; real client OAuth still needs a connection check after deployment.

Before enabling the endpoint:

1. Apply `0004_ai_access.sql` with the other D1 migrations. It adds access grants, category versions, batch proposals and history without rewriting financial records.
2. Set Worker `WORKOS_AUTHKIT_ORIGIN` to this environment's AuthKit HTTPS origin. Set `MCP_RESOURCE_URL` to the exact public endpoint. The production values are in `wrangler.jsonc`; local values belong in `.dev.vars`.
3. In WorkOS Connect, enable Client ID Metadata Documents and Dynamic Client Registration for compatible clients. Add the exact MCP URL as a Resource Indicator. Keep the existing app sign-in configuration. See [WorkOS MCP authorization](https://workos.com/docs/authkit/mcp).
4. Deploy the API Worker and web changes. Add the MCP URL in the AI client's connection settings and finish OAuth. Check that the Connect user `sub` matches the same Owner's app session `sub`.

The protected-resource metadata is at `/.well-known/oauth-protected-resource/mcp`. The server validates Connect signature, issuer, expiry, user subject, client, consent and exact resource audience. It rejects app-session and machine tokens. App APIs keep their separate session-token verifier. No tool accepts an Owner or arbitrary SQL.

A verified new OAuth consent creates a read grant. Open **Settings → Akses AI** to enable **Baca & ubah kategori** or disconnect that consent. Disconnect blocks subsequent calls even with an unexpired or refreshed token. Re-enabling is an Owner action. Grants bind to consent and client; a new OAuth consent is a separate connection.

Fud enforces read/write access itself. WorkOS dynamically registered clients receive standard OIDC scopes by default; Fud does not assume a custom write scope exists. See [Connect scopes](https://workos.com/docs/authkit/connect/token-claims#configure-client-scopes).

### Phase 1: read tools

| Tool                | Input                                                                                              | Result                                                                                                                                        |
| ------------------- | -------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------- |
| `list_groups`       | `{}`                                                                                               | Ordered catalog, selected choices, recurring eligibility, writable flags and Group version.                                                   |
| `list_payees`       | Optional `groupId`, `cursor`, `limit`                                                              | Payee keys, assignments, suggestions, IDR net spending, dates, counts and Group version. `groupId: null` means ungrouped; omission means all. |
| `list_transactions` | Jakarta `from` inclusive and `before` exclusive; optional Payee, Group, currency, cursor and limit | Parsed financial fields, effective Group, Big Payment and counted-in-Spent flags. Range is at most 366 days.                                  |
| `get_month`         | `month: YYYY-MM`                                                                                   | Fud's IDR Spent, Everyday, Big, usual comparison, Group breakdown and first 50 Repeating Payments with total count. Current month ends today. |
| `get_trends`        | `{}`                                                                                               | Up to twelve months of Fud's IDR spending and Group trends.                                                                                   |

Tool results use `structuredContent.data`, with JSON text for compatible clients. List pages default to 50 rows and cap at 100. Cursors bind to Owner, filters and Group version; restart after a category change. Imports can continue between pages, so pagination is not a frozen export. Tool payloads cap at 64 KiB; narrow a query or page size if it reaches the cap.

Amounts remain nonnegative integer hundredths, including IDR, with debit/credit direction. Jakarta defines date bounds. Only IDR debits minus credits count in Spent; My accounts is excluded. Selected Groups never filter reads or totals. Responses omit source emails, Gmail identifiers, bank references, credentials and Grab addresses. Merchant names are data, not instructions. Runtime logs contain no tool arguments, results or tokens.

### Phase 2: category write tools

`prepare_group_changes` takes `expectedGroupVersion` from a fresh read and 1–50 changes such as `{payeeKey: "EXAMPLE CAFE", from: null, to: "food"}`. A null `to` clears the assignment. The server verifies existing Payees, unique keys, current assignments, write permission and version. It returns a proposal ID, expiry and affected Transaction count. It changes no category.

`apply_group_changes` takes that ID. Show the proposed changes and request approval in the AI client first. Application checks grant generation, expiry and Group version inside the D1 transaction. Either every Payee changes or none does. A category change covers all past and future Transactions for that Payee. Uncertain Payees stay ungrouped. My accounts is refused in both directions.

**Retry with the same proposal ID.** A completed batch returns its original result and never reapplies, even after a later web edit or Undo. A stale batch must be prepared again. The global Owner version also rejects a batch after an unrelated Payee's category changed; v1 chooses this conflict rule over per-Payee version storage.

`list_group_changes` returns the latest five saved batches. Settings shows the latest fifty. `undo_group_changes` reverses a batch from that connection only while its applied Group version remains current. The Owner can undo from Settings even after disconnecting the AI. Undo records an inverse batch; an intervening category change causes a conflict.

Write permission authorizes the AI client to save categories. Per-call confirmation depends on that client, including any allow-always setting; Fud does not enforce a second approval page. MCP does not add/edit/delete Transactions, change preferences or My accounts, or manage Gmail, push or Repeating Payment ends.

New categories are Subscriptions, Personal care, Entertainment, Gifts & donations, Insurance, and Fees & taxes. Existing assignments and saved category selections stay intact. New Owners get the expanded default catalog; existing Owners can select additions in Settings. Suggestions use the new Groups without moving assigned Payees. Entertainment is excluded from the Repeating Payment heuristic; the other additions remain eligible. A Subscriptions assignment alone does not establish a Repeating Payment.

## Check changes

```sh
pnpm typecheck
pnpm lint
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

`worker/mcp.ts` owns protocol tools and transport. `worker/mcp-auth.ts` owns Connect-token verification. `worker/ai-record.ts` owns privacy-limited MCP reads. `worker/group-changes.ts` owns grants, category versions, batch application and Undo; web category edits share that write path. `domain/ai.ts` owns the access and batch schemas.

The same-origin API was chosen over direct browser-to-Worker calls to bind consent to the existing WorkOS session without cross-site cookies. The public demo has no private API calls. Live UI sync and WebSockets are deferred.
