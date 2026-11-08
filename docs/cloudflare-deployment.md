# Deploy Fud with Cloudflare

The web app uses `fud-web` with SvelteKit SSR and Workers Static Assets. The existing `fud-api` Worker owns D1, Gmail, Queues, Cron, MCP, and Alerts. Keep their releases separate. WorkOS and Google remain external providers.

## Build and deploy commands

Use Node 24 and pnpm 10.28.2. `pnpm build:cloudflare` installs the frozen lockfile, then runs lint, app and Worker type checks, tests, the production web build, both Worker bundle checks, and the built-Worker platform check. It does not deploy or apply database migrations.

| Command                     | Target                                                      |
| --------------------------- | ----------------------------------------------------------- |
| `pnpm build:cloudflare`     | Verify the repository and build the web Worker              |
| `pnpm deploy:web`           | Check Access, then upload and promote a `fud-web` version   |
| `pnpm check:preview-access` | Check the account's Preview Access policy without deploying |
| `pnpm preview:web`          | Check Access, then publish a branch Preview                 |
| `pnpm deploy:worker`        | Deploy `fud-api` to its existing production environment     |

The commands select their Wrangler config explicitly. A bare `wrangler deploy` selects the API config in this repository.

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

To automate backend releases later, connect the same repository to the existing `fud-api` Worker as a second Builds project. Use the same build command and `pnpm deploy:worker` as its deploy command. Leave API branch previews off until a separate test backend, D1, Queue, and consent settings exist. A web build never deploys the API.

## Protect previews with Cloudflare Access

Before enabling Preview hosts or automatic preview builds, open **fud-web → Access → Protect this Worker behind Access**. Select **Previews only** and allow the reviewer's email addresses. Keep the policy free of Bypass rules and public-path overrides. This protects branch and unique deployment URLs without adding an Access gate to the public production app. See [Access on Workers](https://developers.cloudflare.com/workers/configuration/cloudflare-access/).

Both `pnpm deploy:web` and `pnpm preview:web` refuse to publish unless the API reports a self-hosted Access application for this Worker's Previews, or all account Previews, with an allow policy, no Bypass policy, and no public-path overrides. It checks every policy page. Missing permissions and unsupported responses stop the command. It also checks potentially overriding Worker and hostname applications, including legacy hostname fields. Hostname wildcard matching is conservative and can refuse ambiguous overlaps. This first gate supports `workers.dev` Preview hosts; it refuses custom Preview routes. The Preview command then calls the installed `wrangler preview` with the web config. The production deploy command uses the same gate before `wrangler deploy`. Native Access protection remains an account setting; this script does not create or change policies.

The checked-in `previews` block is empty. Production variables and secrets do not flow into it. Keep Preview base variables and secrets empty for this first stage. Review `/demo`, which uses fictional records. The local platform check verifies that a production session cookie cannot load private records or authenticate an API write under this Preview configuration.

A private integration environment needs a test API and test WorkOS settings. Use a stable web hostname whose WorkOS and Google callback URLs are registered. Native Worker Previews cannot consume Queues or run Cron, so Gmail testing needs a separately deployed test API Worker. See [Preview configuration](https://developers.cloudflare.com/workers/previews/configuration/) and [resource isolation](https://developers.cloudflare.com/workers/previews/resources/).

## Public demo host

`pnpm preview:web` also publishes each branch build to `fud-web-preview`, the `preview` environment in `wrangler.web.jsonc`, at `https://preview.fud.monosodiums.com`. The latest build wins. The host is public and has no Access gate. It has no runtime variables or secrets, so it cannot reach the API or sign anyone in; only `/demo` renders records, all fictional. Never add variables or secrets to `fud-web-preview`. `keep_vars` is top-level only, so a variable set in the dashboard would survive deploys.

The first `wrangler deploy --config wrangler.web.jsonc --env preview` created the Worker and its custom domain. Builds then run `wrangler versions upload` and `wrangler versions deploy` against it, with Workers Builds' name and tag pins cleared. Those commands leave the custom domain alone, so the build token needs no zone permissions.

## Production runtime

`fud-web` serves `https://fud.monosodiums.com` through the custom domain in `wrangler.web.jsonc`. Each push to `main` deploys it through Workers Builds. `pnpm deploy:web` uploads and promotes a version instead of running `wrangler deploy`, because the Builds token has no zone permissions and `wrangler deploy` reapplies the custom domain. To change the domain, run `pnpm exec wrangler triggers deploy --config wrangler.web.jsonc` with a login that can edit DNS. Its runtime settings are Worker secrets, not build variables.

| Name                     | Value                                           |
| ------------------------ | ----------------------------------------------- |
| `FUD_API_URL`            | The `fud-api` workers.dev origin                |
| `WORKOS_CLIENT_ID`       | The WorkOS Production client in Kecil's Project |
| `WORKOS_REDIRECT_URI`    | `https://fud.monosodiums.com/callback`          |
| `WORKOS_API_KEY`         | That environment's API key                      |
| `WORKOS_COOKIE_PASSWORD` | 48 random bytes, base64url                      |

Change one with `pnpm exec wrangler secret put <NAME> --config wrangler.web.jsonc`. Secrets persist across deploys and never reach branch Previews or `fud-web-preview`. A new cookie password signs every device out once. `workers_dev: false` keeps the `fud-web.<account>.workers.dev` hostname off. Keep backend Gmail and VAPID credentials on `fud-api`.

## Cutover record

On 2026-11-08 `fud.monosodiums.com` moved from Vercel to `fud-web`. The Vercel project could not reveal its secret values, so the cutover used a new cookie password and signed existing sessions out. Wrangler cannot attach a custom domain over an external DNS record, so one script deleted the DNS-only Vercel CNAME and ran `wrangler triggers deploy` right after, restoring the record if the attach failed. That swap needs a token with Zone DNS Edit on `monosodiums.com`.

The Vercel project `kecildev/fud` has no Git connection and still holds its last Next.js deployment. To roll back, delete the `fud-web` custom domain and create a DNS-only CNAME from `fud` to `e698d8c7bf47175c.vercel-dns-017.com`. Delete the Vercel project after the rollback window.
