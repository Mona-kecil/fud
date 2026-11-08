# Port contracts

The user chose SvelteKit with populated server-rendered private pages and the existing financial Worker. The architecture comparison selected the SSR data design and retained a persistent browser shell. The independent judge flagged stale bootstrap data and Owner changes as the main integration risks.

## Shared data

`src/lib/bootstrap.ts` is the server-to-browser contract. `src/lib/record-types.ts` defines the record consumed by the screens. Only safe data crosses this boundary. The server never returns tokens or session objects.

The page renders `<Root {bootstrap} />` from `src/lib/Root.svelte`. The shell is keyed by verified Owner. Browser state is created per component instance. A ready server record seeds the same resource cache used after hydration. An auth failure clears private snapshots and cannot display cached data. Transport and server failures may restore an Owner-scoped snapshot.

Observable state uses Svelte runes. Request caches, scroll positions, and temporary grouping collections use plain Maps and Sets. The blanket lint preference for reactive collections is disabled because reactive bookkeeping can mutate state while a derived Payee lookup runs. The controller tests cover that lookup and stale-response behavior.

Use SvelteKit 3.1.1, Svelte 5.57.3, Cloudflare adapter 8.0.2, and Vite plugin Svelte 7.3.1. Current Kit uses configuration in `vite.config.ts`. Shallow navigation uses `goto` with `shallow: true` and reads `page.shallow?.url ?? page.url`. Follow the installed types and current docs.

## Source ownership

The parent owns package and build configuration, server routes, authentication, the gateway, static asset relocation, server tests, browser verification, and the final removal of old framework files.

The screen writer owns Svelte ports of the components in `app/nota/{ai,emails,gmail,inbox,month,mosaic,pace,paper,payee,settings,trends,where}.tsx` plus `PushControl.svelte`. Use one PascalCase Svelte file per named component in `src/lib/nota`. Preserve the existing named component names, such as `MonthBar.svelte`, `TotalSlip.svelte`, `PayeeView.svelte`, `Slip.svelte`, and `Rolling.svelte`. Keep helpers private unless another component needs them. Use `getNota()` from `src/lib/nota/context.ts`. It returns the existing Nota contract. Use the existing CSS module at `app/nota/nota.module.css` and pure helpers at `app/{month,money,pace,standing}.ts`. Keeping these pure files avoids backend and test import churn.

The controller writer owns `Root.svelte`, `OwnerApp.svelte`, `Demo.svelte`, `SignedOut.svelte`, the browser record controllers, `src/lib/nota/{Nota,GroupSheet,Icon}.svelte`, Svelte context and browser hooks. It adapts `app/data.ts` and `app/snapshot.ts` to framework-free types. It owns the shared stylesheet when the replacement drawer needs selectors. It does not edit screen files, routes, package files, or server code.

`Icon.svelte` takes `name` matching the existing exported icon function names. `GroupSheet.svelte` keeps the current sheet, suggestions, period, onClose, and onSave props. All screen components keep their current prop names. Use `children` snippets where React accepted children. The controller writer publishes `getNota`, `useMonth`, `cx`, `ink`, and the existing formatting helpers from the new context file.

Writers use separate worktrees. The parent integrates commits. No writer deploys, pushes, opens a PR, changes secrets, or edits `.agents`, `.claude`, or `skills-lock.json`.

## Behavior checks

Preserve Group suggestions, optimistic edits, request-race protection, inbox selection and scroll, mobile Back and Forward handling, direct Payee links, focus restoration, reduced motion, demo reset and onboarding, push registration, and Owner-scoped snapshots.

The current public demo renders Settings on the phone for `/demo/emails`. Preserve that route behavior during this port. The existing screen capture checks sixteen mobile and desktop paths and makes no private API calls.

The web build must use the existing Plus Jakarta Sans font and mascot files. The parent relocates public files to `static` and provides the font. No UI copy or layout redesign belongs in this migration.
