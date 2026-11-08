# Review the SvelteKit migration

Fud moves its web application from Next.js and React to SvelteKit. Private pages return financial records in the initial HTML. The Svelte shell keeps the existing screen state, optimistic edits, and navigation behavior after hydration.

The [Cloudflare deployment continuation](cloudflare-deployment.md) adds the native build commands, private-preview gate, and account activation steps. Its [verification output](cloudflare-verification.txt) records the later checks.

The checked-in web deployment moves from Vercel to a separate Cloudflare Worker. This PR does not change the live host. After cutover, requests follow this path.

```mermaid
flowchart LR
  Browser -->|page request| Web["SvelteKit web Worker"]
  Web -->|session| WorkOS
  Web -->|verified access token| API["Existing API Worker"]
  API --> D1
  Web -->|HTML and safe page data| Browser
  Browser -->|edits and refreshes| Gateway["Same-origin gateway"]
  Gateway --> API
  Cron --> Queue
  Queue --> Import["Gmail importer"]
  Import -->|search, metadata, admitted bodies| Gmail
  Import -->|parsed records| D1
```

Initial data loads on the server. Later edits and refreshes go through the same-origin gateway. Gmail imports continue in the existing backend. Svelte still runs in the browser for filters, dialogs, optimistic edits, and preferences.

## Start with the server boundary

Read `src/hooks.server.ts`, then `src/lib/server/auth.ts`, `bootstrap.ts`, and `gateway.ts`.

The web Worker owns the WorkOS session. It forwards its access token to the existing API Worker. Page data contains validated record fields and an Owner cache key. It contains no session token or credentials. The API Worker still derives the Owner from its verified token.

The gateway retains its route and query allowlists, same-origin writes, 8 KiB body limit, fixed errors, and private cache headers. The Gmail callback still converts its query into an authenticated server POST. Sign-out removes the current device registration before it ends the session.

Authentication entry points bypass refresh of a previous session. Review this with the account-switch tests. The callback's new session must win when an expired cookie belongs to another Owner.

## Review browser state next

Read `src/lib/bootstrap.ts`, `Root.svelte`, `owner.svelte.ts`, and `resource.svelte.ts`.

A successful server response seeds the browser resource cache. Each mounted Owner gets a separate controller. Failed authentication clears private snapshots. Transport and server failures can use the Owner's saved monthly data. A late request cannot replace a newer selection or write a snapshot after disposal.

Then read `src/lib/nota/Nota.svelte`, `GroupSheet.svelte`, and `saves.svelte.ts`. These own navigation, pending Group saves, the Payee overlay, focus, and Back behavior. The Group sheet now uses a native dialog. The drag handle is a native button. Rolling amounts use the shared framework-free animation helper.

## Compare the screens

The PascalCase components in `src/lib/nota` replace the JSX functions in the removed React screens. Their labels, calculations, CSS classes, and layout remain the same. `app/` retains the existing pure presentation helpers, IndexedDB snapshots, HTTP methods, and styles. It has no Next.js or React code.

The demo still uses fictional records. Its edits stay in sessionStorage, and its screens make no private API calls.

Transaction rows render as links. They open Payees before hydration and support modified clicks. Hydrated clicks retain the existing overlay and Back behavior.

The captured mobile month, desktop month, and Group sheet use fictional demo data.

![Mobile month](sveltekit-review/mobile-month.png)

![Desktop month](sveltekit-review/desktop-month.png)

![Group sheet](sveltekit-review/group-sheet.png)

## Run the checks

Use Node 24 and pnpm 10.28.2. The automated checks use local fixtures and do not contact production.

```sh
pnpm install --frozen-lockfile
pnpm lint
pnpm typecheck
pnpm test
pnpm build
pnpm check:web
pnpm check:platform
pnpm exec wrangler deploy --config wrangler.jsonc --env production --dry-run
```

With `pnpm dev` running, these commands drive system Chrome and save evidence under `.verify/svelte-migration/current`:

```sh
node scripts/check-web.mjs
node scripts/check-web-interactions.mjs
node scripts/check-web-links.mjs
```

The screen check covers eight routes at phone and desktop widths. The interaction check covers sheet focus, Back, persisted Group edits, saved view preferences, onboarding Back and Forward, and demo reset. Both reject browser errors and private API calls from the demo. The link check opens a Payee with JavaScript disabled and checks that search and Group filters survive.

`pnpm check:platform` exercises the built web Worker in Miniflare. Signed fixture sessions and mocked external responses cover populated SSR, concurrent Owners, secret stripping, public demo access, PKCE callbacks, account switching, and logout.

The integrated run passed 645 tests in 26 files, lint, type checks with zero Svelte warnings, the production build, both Worker bundle checks, the platform check, and all three browser scripts. These checks verify behavior and rendering. They do not measure a performance improvement.

The [captured verification output](sveltekit-review/verification.txt) records the test, type, build, platform, and browser results. Full local logs stay under ignored `.verify/`; the commands above reproduce them.

## Inspect deployment separately

`wrangler.web.jsonc` describes the new web Worker. The existing `wrangler.jsonc`, financial Worker, domain functions, and D1 migrations have no changes in this PR. No database conversion is required.

The web environment renames `NEXT_PUBLIC_WORKOS_REDIRECT_URI` to server-only `WORKOS_REDIRECT_URI`. It uses the existing WorkOS settings and API origin. Keep the existing web hostname and OAuth callback paths during cutover. Follow the README's web deployment steps after approval.

This run does not deploy, merge, change production credentials, or change provider settings. Local checks use fixture Google and WorkOS responses. Hosted consent, production cookies, and Home Screen sign-in and push on a physical iPhone remain deployment checks.

During cutover, verify both an existing session and a fresh login before moving the hostname. Keep the previous web deployment available for rollback. The backend and database can serve either web version.

The existing Vercel Git integration still builds with its Next.js preset. Its [PR preview](https://vercel.com/kecildev/fud/GVk6H5WJfPNk9xPDCPEdvLyUrsoT) failed with `NEXT_NO_VERSION` after installing this branch. This check targets the retired deployment. Retire the Vercel Git deployment integration and update any required branch check during Cloudflare cutover. The production host and Vercel project settings remain unchanged by this PR.

The existing project verification skill still targets the retired Convex architecture. Its protected files remain unchanged. Use the committed browser and platform checks above for this migration.

The append-only decision trail is `docs/sveltekit-decisions.tsv`. Its first three timestamps were placeholders and are superseded by the correction row. Read later rows as the recorded event times.
