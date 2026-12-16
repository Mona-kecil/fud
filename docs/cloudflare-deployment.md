# Deploy Fud with Cloudflare

The web app uses `fud-web` with SvelteKit SSR and Workers Static Assets. The existing `fud-api` Worker owns D1, Gmail, Queues, Cron, MCP, and Alerts. Keep their releases separate. WorkOS and Google remain external providers.

## Build and deploy commands

Use Node 24 and pnpm 10.28.2. `pnpm build:cloudflare` installs the frozen lockfile, then runs lint, app and Worker type checks, Knip, tests, the production web build, both Worker bundle checks, and the built-Worker platform check. It does not deploy or apply database migrations.

| Command                     | Target                                                             |
| --------------------------- | ------------------------------------------------------------------ |
| `pnpm build:cloudflare`     | Verify the repository and build the web Worker                     |
| `pnpm deploy:web`           | Check Access, then upload and promote a `fud-web` version          |
| `pnpm check:preview-access` | Check the account's Preview Access policy without deploying        |
| `pnpm preview:web`          | Check Access, then publish a branch Preview                        |
| `pnpm deploy:worker`        | Deploy `fud-api` to production (CI runs it after a push to `main`) |

The commands select their Wrangler config explicitly. A bare `wrangler deploy` selects the API config in this repository.

## Spending rules rollout

1. Back up D1 and record the restore point. Apply migrations through `0010_merchant_types.sql` while the previous API still serves traffic. D1 applies the migration as a batch. The replacement preferences table preserves existing rows and supplies the former default for inserts from the new API. The migration creates the spending rule history and adds a transfer flag that defaults to zero for old imports and old Worker writes. Check existing preferences, a new Owner save, a rule change and Undo, and a fictional transfer import in staging.
   Migration 0007 adds a disabled receipt permission and a table for expiring layout attempts. Keep `FUD_RECEIPT_AI` unset through the cutover. After the [receipt privacy and provider checks](../README.md#optional-receipt-recognition), enable `masked-v1` on the API Worker only. Check opt-in, a repeated layout, revocation during a request and reconnect with fictional mail. Disable the flag before rolling back to a build without receipt permission checks.

   Migration 0008 backfills daily totals. Run it against a staging copy first and verify the imported totals. Migration 0009 requires 0008. Migration 0010 adds merchant recognition, correction provenance and provider cost counters. Apply all three before deploying the API, then deploy the web Worker after the Home endpoint responds.

2. Deploy the matching API and web builds in a coordinated cutover. Avoid mixing web and API versions during the switch. The preference request and dashboard response shapes changed. Reload stale web clients. Migration 0006 adds the incoming-money flag. The computed incoming flag also recognizes earlier BCA cash deposits, including writes by the previous API during rollout. Check that deposits no longer lower spending and that refunds still do. Test a payment, an incoming transfer and a refund on a fictional mailbox before offering the wider Gmail search. Older API versions cannot read grants with the new receipts source and would count incoming transfers as refunds. After activation use a compatible rollback build that understands both fields, or roll forward.
3. After the rollback window closes and no old API versions serve traffic, back up D1 again. In a separate release, copy `docs/retire-payment-threshold.sql` to the next numbered file in `migrations/` and apply it. This step deletes the obsolete threshold values and prevents rollback to an API that reads them. The cleanup stays outside the automatic migration directory until then.

## Tanya Fud rollout

Apply migrations 0011 and 0012 before deploying the API Worker. Deploy the web Worker last. The old single-question endpoint remains available during rollout. Set `FUD_PAID_OWNER_IDS` only on the API Worker for paid accounts. Check a fictional conversation, a follow-up and deletion. Expired messages disappear on read. The scheduled cleanup removes expired rows hourly in production. Private staging runs maintenance on authenticated opens.

## API Worker settings

Apply migrations through 0013 before deploying Operations. Configure `FUD_OPERATOR_IDS` with the WorkOS subjects for that environment on the API Worker. The authenticated operator page is `/operations` on the web host. Branch Previews have no operator access. Check the route with an operator and a regular session.

`FUD_SAMPLE_EVERY` defaults to 10 for successful requests on monitored routes. The API counts every 5xx and 429 outcome on those routes, including chat stream failures. Worker Logs can filter on `fud_api_outcome`, `fud_background_failed`, and `fud_provider_failed`. These events contain fixed labels, outcome, and duration. Keep invocation logging disabled to avoid capturing private request context.

`FUD_AI_DAILY_CALLS` and `FUD_AI_MONTHLY_CALLS` default to 60 and 600 calls per Owner. Within those limits, `FUD_AI_RECEIPT_DAILY` and `FUD_AI_RECEIPT_MONTHLY` default to 12 and 240. `FUD_AI_CATEGORY_DAILY` and `FUD_AI_CATEGORY_MONTHLY` default to 12 and 180 for JeV. Each provider attempt consumes one call. Limits reset at midnight in Jakarta. Unset a cap to use its default. Zero, empty or invalid values block that class of calls.

Leave `FUD_MERCHANT_AI` unset until the [JeV pilot checks](../README.md#optional-merchant-recognition) are complete. Enable it only on the API Worker. Verify the Owner can opt out during an active job. Removing the flag stops new JeV calls. The Owner can still revoke access and clear stored recognition results.

## Connect Workers Builds

After creating `fud-web`, open **Workers & Pages → fud-web → Settings → Builds → Connect**. Authorize the Cloudflare GitHub App for `Mona-kecil/fud`. Set these values.

| Setting                                  | Value                                         |
| ---------------------------------------- | --------------------------------------------- |
| Production branch                        | `main`                                        |
| Root directory                           | `/`                                           |
| Build command                            | `pnpm build:cloudflare`                       |
| Deploy command                           | `pnpm deploy:web`                             |
| Preview command                          | `pnpm preview:web`                            |
| Build variable `NODE_VERSION`            | `24`                                          |
| Build variable `SKIP_DEPENDENCY_INSTALL` | `1`                                           |
| Build variable `CLOUDFLARE_ACCOUNT_ID`   | The account that owns `fud-api` and `fud-web` |

Use a custom build token with **Workers Scripts Edit** and **Access Apps and Policies Read**, scoped to this account. Both web publishing commands need the Access read permission because production versions also have Preview URLs. Workers Builds supplies the selected token to Wrangler; do not put it in application runtime variables or Git. Keep development dependencies available during installation.

Build settings and runtime settings are separate. The [Builds configuration](https://developers.cloudflare.com/workers/ci-cd/builds/configuration/) and [build image](https://developers.cloudflare.com/workers/ci-cd/builds/build-image/) describe these settings. The [Builds API](https://developers.cloudflare.com/workers/ci-cd/builds/api-reference/) requires a user-scoped token with Workers Builds Configuration Edit, separate from the token used to deploy builds. An account-scoped API token fails the Builds API, even when it is active. Use a user token under **My Profile** with the required account permissions. The current connection uses the existing Workers Builds token. GitHub App authorization is a separate prerequisite. If the API creates a legacy non-production trigger, call `POST /accounts/{account_id}/builds/workers/{worker_tag}/migrate_to_previews` with `deploy_command` set to `pnpm preview:web`. Confirm that the returned `previews_enabled` is `true`.

A web build never deploys the API.

## Deploy the API from GitHub Actions

`.github/workflows/api.yml` runs `pnpm verify` on every pull request and every push to `main`. After a push to `main` passes, it applies D1 migrations to `fud-staging` and deploys `fud-api-staging`, then does the same for `fud` and `fud-api`. One deploy runs at a time.

The workflow deploys `fud-gemini` first. Gemini answers HTTP 400 to some Cloudflare locations, and cron triggers and queue consumers run wherever Cloudflare has capacity. `fud-gemini` is placed in `gcp:asia-southeast1` and forwards Gemini requests only. It has no public URL and holds no key. The staging and production API Workers reach it through the `GEMINI_EGRESS` service binding. Local `wrangler dev` calls Gemini directly.

A migration merged to `main` reaches both databases within minutes. Keep a migration that needs a coordinated cutover outside `migrations/` until its release, as with `docs/retire-payment-threshold.sql`.

The workflow reads the repository secret `CLOUDFLARE_API_TOKEN` and the repository variable `CLOUDFLARE_ACCOUNT_ID`. Create the token under **My Profile → API Tokens** from the **Edit Cloudflare Workers** template, scoped to this account, and add **D1 Edit** and **Queues Edit**. Leave API branch previews off until a separate test backend, D1, Queue, and consent settings exist.

## Protect previews with Cloudflare Access

Before enabling Preview hosts or automatic preview builds, open **fud-web → Access → Protect this Worker behind Access**. Select **Previews only** and allow the reviewer's email addresses. Keep the policy free of Bypass rules and public-path overrides. This protects branch and unique deployment URLs without adding an Access gate to the public production app. See [Access on Workers](https://developers.cloudflare.com/workers/configuration/cloudflare-access/).

Both `pnpm deploy:web` and `pnpm preview:web` refuse to publish unless the API reports a self-hosted Access application for this Worker's Previews, or all account Previews, with an allow policy, no Bypass policy, and no public-path overrides. It checks every policy page. Missing permissions and unsupported responses stop the command. It also checks potentially overriding Worker and hostname applications, including legacy hostname fields. Hostname wildcard matching is conservative and can refuse ambiguous overlaps. This first gate supports `workers.dev` Preview hosts; it refuses custom Preview routes. The Preview command then calls the installed `wrangler preview` with the web config. The production deploy command uses the same gate before `wrangler deploy`. Native Access protection remains an account setting; this script does not create or change policies.

The checked-in `previews` block is empty. Branch Previews have no private settings. The fictional demo runs only on loopback hosts such as `http://localhost:3100/demo`. Branch builds do not publish to staging.

## Private staging

`https://preview.fud.monosodiums.com` serves `fud-web-staging`. Its Cloudflare service binding calls `fud-api-staging` without a public API hostname. Only the verified WorkOS Staging user in `FUD_STAGING_OWNER_ID` can open the record. Set this secret on both Workers. Use the ID from the staging environment. Sessions use a separate cookie password.

- Web secrets include `WORKOS_API_KEY` from Staging and a random `WORKOS_COOKIE_PASSWORD`. Register the staging origin plus `/callback` and allow logout back to the origin.
- API secrets include a fresh 32-byte base64url `TOKEN_ENCRYPTION_KEY`, `GMAIL_CLIENT_ID` and `GMAIL_CLIENT_SECRET`. Use a separate Google OAuth web client and register `https://preview.fud.monosodiums.com/api/fud/gmail/callback`. Keep the encryption key stable between releases.
- Apply migrations with `pnpm exec wrangler d1 migrations apply fud-staging --remote --config wrangler.jsonc --env staging`. Run `pnpm verify`, then `pnpm deploy:staging` to publish the API and web Workers in order. The staging API uses `fud-staging` and `fud-jobs-staging`.
- Staging syncs Gmail on connection and on a stale open or resume. Queued imports continue after closing the app. Staging checks for due maintenance on a fresh authenticated Home request. It has no independent Cron schedule.

## Production runtime

`fud-web` serves `https://fud.monosodiums.com` through the custom domain in `wrangler.web.jsonc`. Each push to `main` deploys it through Workers Builds. `pnpm deploy:web` uploads and promotes a version instead of running `wrangler deploy`, because the Builds token has no zone permissions and `wrangler deploy` reapplies the custom domain. To change the domain, run `pnpm exec wrangler triggers deploy --config wrangler.web.jsonc` with a login that can edit DNS. Its runtime settings are Worker secrets, not build variables.

| Name                     | Value                                           |
| ------------------------ | ----------------------------------------------- |
| `FUD_API_URL`            | The `fud-api` workers.dev origin                |
| `WORKOS_CLIENT_ID`       | The WorkOS Production client in Kecil's Project |
| `WORKOS_REDIRECT_URI`    | `https://fud.monosodiums.com/callback`          |
| `WORKOS_API_KEY`         | That environment's API key                      |
| `WORKOS_COOKIE_PASSWORD` | 48 random bytes, base64url                      |

Change one with `pnpm exec wrangler secret put <NAME> --config wrangler.web.jsonc`. Secrets persist across deploys and never reach branch Previews or staging. A new cookie password signs every device out once. `workers_dev: false` keeps the `fud-web.<account>.workers.dev` hostname off. Keep backend Gmail and VAPID credentials on `fud-api`.

## Cutover record

On 2026-11-08 `fud.monosodiums.com` moved from Vercel to `fud-web`. The Vercel project could not reveal its secret values, so the cutover used a new cookie password and signed existing sessions out. Wrangler cannot attach a custom domain over an external DNS record, so one script deleted the DNS-only Vercel CNAME and ran `wrangler triggers deploy` right after, restoring the record if the attach failed. That swap needs a token with Zone DNS Edit on `monosodiums.com`.

The Vercel project `kecildev/fud` has no Git connection and still holds its last Next.js deployment. To roll back, delete the `fud-web` custom domain and create a DNS-only CNAME from `fud` to `e698d8c7bf47175c.vercel-dns-017.com`. Delete the Vercel project after the rollback window.
