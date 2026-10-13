---
name: verify
description: Verify fud's mobile web UI with the real Next app, local Convex, and WorkOS Staging auth. Use after UI or spending changes, to reproduce a user path, or to capture proof before Owner review.
---

# Verify fud

Work from the fud checkout. Read [the feature index](features/README.md) and the recipe for each feature under review. Use Node 24, pnpm 10.28.2, the installed repo dependencies, and system Google Chrome. Do not install dependencies in this repo or put a pnpm store here.

Require a Unix host with process-group signals, `ps -axo pid=,ppid=,pgid=,lstart=`, and `lsof -nP -iTCP:<port> -sTCP:LISTEN -t`. The helpers detect unsupported process and listener commands with a requirement message. Doctor launches and closes headless Chrome through Playwright's `chrome` channel; it does not assume a macOS application path.

## Launch

Run these commands from the repo root. Keep the same `RUN_ID` through cleanup. Pick a new id for each attempt; launch refuses an existing evidence directory.

```sh
RUN_ID="verify-$(date -u +%Y%m%d-%H%M%S)"
.claude/skills/verify/scripts/launch.mjs "$RUN_ID"
```

Launch starts an anonymous Convex backend from a temp copy of `convex/`, `convex.json`, and `package.json`, with symlinked `node_modules`. It strips cloud and self-hosted Convex selection variables. It sets the local `OWNER_WORKOS_USER_ID` from `VERIFY_WORKOS_USER_ID` and `WORKOS_CLIENT_ID` from Staging. A fictional `INBOUND_EMAIL_SECRET` exists only on this backend. It waits for `Convex functions ready`, adds a newline to the copied auth config to trigger its owning watcher's redeploy after env setup, waits for the next ready signal, and imports fictional JSONL through the real schema. A second `convex dev --once` would refuse the backend already running on these ports.

Next runs with `next dev --webpack` from a separate temp copy of the checkout with symlinked `node_modules`. The checkout's Turbopack root rejects a node_modules symlink outside that temp tree; Webpack serves the same copied app without a config edit. Next receives Staging WorkOS settings and the local `NEXT_PUBLIC_CONVEX_URL` through its process environment. The copies exclude env files and caches. Both copies keep the checkout code, including the proxy and Owner gate. Three free ports exclude 3000. Launch installs `playwright-core@latest` into scratch; it uses no new repo dependency.

Readiness requires Next's `Ready in` log line and `GET /` returning 200. The helper prints `READY <app URL>`, `BACKEND <local backend URL>`, and `EVIDENCE <path>`. Run state lives in `.verify/runs/$RUN_ID.json`. Server logs live in the private temp directory named there. Do not copy raw logs or state into evidence. Launch cleans a failed attempt before exiting. Other failed commands require the Cleanup command below before retrying.

Convex CLI stdout and stderr append to scratch's private `convex.log`. A failed CLI command prints its last 40 lines after credential-value redaction and records a tail of up to 12 lines and 4,000 characters in `actions.jsonl`. WorkOS keys also receive pattern redaction. Cleanup removes the raw log with scratch.

Credentials must exist before launch:

- `.env.verify.local`, mode 0600: `VERIFY_WORKOS_EMAIL`, `VERIFY_WORKOS_PASSWORD`, `VERIFY_WORKOS_USER_ID`.
- `.env.local`: `WORKOS_API_KEY` with a Staging `sk_test_` key, `WORKOS_CLIENT_ID`, `WORKOS_COOKIE_PASSWORD` with at least 32 characters.

Refer to these names; never print their values. Do not create users, change WorkOS settings, use production WorkOS, or select the Owner's Convex cloud deployment. Stop if a production-code change is needed.

## Doctor

```sh
.claude/skills/verify/scripts/doctor.mjs "$RUN_ID"
```

This read-only check requires recorded server PIDs, owned listeners on all three ports, the local Convex version endpoint, seeded Transaction count, Chrome, env presence and file mode, Next 16, and AuthKit 4.4.0. It checks that a request without a session returns the signed-out view. It writes `doctor.json` without env values. Run it again when a server or route behaves outside the recipe. Sign-in and Drive prove session validity and the Owner gate.

## Drive

Sign in through the WorkOS Staging API:

```sh
.claude/skills/verify/scripts/sign-in.mjs "$RUN_ID"
.claude/skills/verify/scripts/drive.mjs "$RUN_ID" all
```

Sign-in calls the installed `@workos-inc/node` SDK's `userManagement.authenticateWithPassword` with `session: { sealSession: true, cookiePassword: WORKOS_COOKIE_PASSWORD }`. It checks the returned user against `VERIFY_WORKOS_USER_ID`, then adds the seal as the `wos-session` cookie. AuthKit 4.4.0's `dist/esm/session.js` reads this cookie and unseals it through iron-session; the SDK seals the user, access token, refresh token, and auth metadata in that format. Cookie options match local HTTP: Path `/`, HttpOnly, SameSite Lax, Secure false. No hosted AuthKit UI is driven. The configured redirect stays `http://localhost:3000/callback`; this workflow does not visit that callback.

The helper opens the real dashboard and writes browser storage state with mode 0600 into scratch. The proxy checks the session JWT, `withAuth()` chooses the signed-in route, the app sends the WorkOS access token to Convex, and the public queries pass the shared Owner gate. Drive also verifies the context's sealed session through the SDK's `loadSealedSession().authenticate()` and uses its access token for read-only public-query assertions. It does not depend on a separate short-lived JWT cookie. No auth, query, mutation, or route is mocked.

Playwright launches `chromium.launch({ channel: "chrome" })`. Mobile uses 430×932 at scale factor two, touch, and Asia/Jakarta time. Desktop uses a separate 1440×900 context at scale factor one with mobile and touch disabled. Each Chrome launch owns a recorded process group. The current Nota locators are:

- Month: navigation `Spending month`, buttons `Previous month` and `Next month`, text `Spent so far in <month>`, heading `Pace`, region `Transactions`, and named Transaction buttons.
- Groups: section headed `Groups`, radiogroup `Show Groups as`, radios `Usual` and `Blocks`. The stored ids are `tally` and `blocks` under localStorage and cookie key `nota.view`.
- Trends: navigation `Sections` link `Trends`, heading `Trends`, group `Months` with twelve named bar buttons, section headed `Spent each month` with a live readout and `Open <month>` button, and section headed `Groups against usual` with Group buttons and `Usual by …` text.
- Payee: heading `Lantern Market`, region `Payee Transactions`, button `Show earlier payments`, sticky button `Back`, and list `Spent each month` with month links. History headings include a payment count; match the month prefix.
- Group sheet: Month section headed `Needs a Group`, button `Other Group`; Payee button `Change`; dialog `Kopi Orbit`; buttons `Food & drink · Suggested` and `Remove group`. Escape closes the sheet without assigning a Group.
- Big Payments: unnamed section scoped by heading `Big Payments`, with four named buttons that open Payee routes.
- Emails: heading `Emails`, lead beginning `Last email`, and section headed `Inbound Emails` with real fixture rows.
- Desktop: navigation `Sections` with visible `fud` and exact links `Month`, `Trends`, and `Emails`.
- Unknown path: use the signed-in context request client; require HTTP 404 and the not-found copy.

For a focused run, replace `all` with `signed-out`, `month`, `groups-view`, `trends`, `payee`, `group-suggestion`, `big-payments`, `emails`, `desktop`, or `not-found`. Every mode checks the original three signed-out routes, the real local backend, and Owner refusal and restoration. `all` runs all ten mapped features. Focused runs prove only their recorded paths. Keep credentials and browser state out of transcripts, screenshots, traces, and HAR files.

## Evidence

Evidence lives at `.verify/evidence/$RUN_ID/`, which git ignores and cleanup preserves. `launch.json` names URLs, PIDs, ports, scratch, readiness, and viewport. `seed.json` names fictional data and independent expected totals. `actions.jsonl` records feature ids, actions, URLs, timestamps, and resulting state. `drive-all.json` records status codes, backend connection, assertions, Owner refusal and restoration, and `clientErrors`. The shared context collects every page's `pageerror` and `console.error` events. It checks them before and after each screenshot and at each feature's end. Any error fails the drive with its feature, URL, and message scrubbed through the credential scrub. The error list also retains Next overlay issues; a clean drive requires `clientErrors: []`. Each UI capture pairs a PNG with an ARIA snapshot and an action record with zero client errors and Next issues.

To test this failure path without changing app code, run `VERIFY_CLIENT_ERROR_PROBE=1 .claude/skills/verify/scripts/drive.mjs "$RUN_ID" all` after Launch, Doctor, and Sign-in. This opt-in self-test throws `verify-probe` through a browser timer after Month loads. Require exit 1, a scrubbed failure naming `verify-probe`, and the recorded error in `drive-all.json`, then run Cleanup. Use a new run id and omit the flag for the clean proof. The flag applies only to Drive.

Proof must exercise the real user path. Capture the action and the resulting fud screen, not only the final state. Verify side effects beside the UI: Group confirmation must survive a reload and a read-only read of the stored Group. Use mocks only at an existing production boundary; these helpers use none. If a future safe path uses dry-run or test mode, observe which files, network calls, rows, or refs it skips; the mode name proves nothing. Record each feature id and entry point. Report the attempted command and unmet precondition for an unreachable path. Never claim a skipped entry point from another path's result.

Require these artifacts for a full run:

- `launch.json`, `doctor.json`, `seed.json`, `actions.jsonl`, `drive-all.json`, and `cleanup.json`.
- `signed-out-{month,trends,payee}.png`: each HTTP 200, Continue with Google, no seed names or amounts in visible text, and no local backend connection. Response HTML must contain no seed data beyond the Payee key supplied in the request; Next reflects that input in Flight.
- `month.png`, `month-groceries.png`, and `month-previous.png`: lead and totals, Groceries filter, and previous month. Actions also prove Next month and disabled current-month boundary.
- `groups-blocks.png` and `groups-blocks-reloaded.png`: Blocks before and after reload. Read the reload response Flight HTML for Dashboard prop `initialView: blocks`, then check the first loaded radio. Record this method, both stores, and restored tally. The Owner gate renders before live data; this checks the server prop, not server-rendered tiles.
- `big-payments.png` and `big-payment-payee.png`: four rows and Marble Desk. Record all four Payee route checks.
- `trends-usual.png`, `trends-against-usual.png`, `trends-picked.png`, and `trends-direct.png`: lead, twelve bar buttons, Usual rows, changed readout, and direct route. Record both Month returns.
- `payee-before.png`, `payee-after.png`, and `payee-repeating.png`: three then nine Transaction months, first-new-heading focus, and Repeating Payments entry. Record sticky Back and chart link.
- `group-suggestion.png`, `group-payee-suggestion.png`, and `group-confirmed.png`: Month Other Group and Payee Change sheets, confirmed Group after reload, and stored Group evidence. Remove it through the UI to restore Not grouped.
- `emails.png`: last-email lead and fictional Inbound Emails, with no client errors.
- `desktop-{month,trends,emails}.png`: 1440×900 sidebar navigation. Record non-mobile settings and active links.
- Every PNG has a matching `.aria.txt` file and action record with zero client errors and Next issues. Each PNG shows the fud screen under test; the phone layout has no wordmark, and a proof never injects one.
- Unknown-route proof in the drive JSON and actions: the same sealed Owner session returns HTTP 404 through a real context request. No screenshot is required.
- Owner negative proof: set a fictional Owner id on this local backend, require public Month query null and the refusal heading, then restore the test Owner and confirm the data returns. Do not capture that screen: it prints `VERIFY_WORKOS_USER_ID`.
- Cleanup: recorded PIDs and owned listeners gone, foreign listeners recorded, scratch removed, port 3000 unchanged, and surviving evidence sizes.

Report every command and exit code. A failed run is a failed proof. Do not replace it with an unexecuted recipe. Inspect screenshots as well as assertions. Mobile Chrome emulation covers this UI path; it does not prove phone hardware, Safari, hosted sign-in, Gmail Sync, or Parser behavior.

## Cleanup

```sh
.claude/skills/verify/scripts/cleanup.mjs "$RUN_ID"
```

Cleanup checks process identity against launch records, signals only recorded process groups, then kills surviving recorded PIDs. It never kills by process name. It checks the three ports, compares port 3000's listeners with the baseline, removes the temp directory and `.verify/runs/$RUN_ID.json`, and lists retained evidence with sizes. Browser helpers close Chrome in `finally`; cleanup also handles recorded Chrome groups left by an interrupted drive. If launch already cleaned a failure, inspect its `cleanup.json`; there is no live run state to clean twice. Do not delete evidence during retries.

Once recorded processes are gone, a foreign listener on a run port does not block removal of this run's scratch and state. Cleanup marks that port `foreign: true` in `cleanup.json` and never signals the foreign process.

## Gotchas

- A route or month heading can appear while Convex still loads. Every capture waits for that route's loaded content, settled route requests, and Loading or Opening status text to disappear. Native History can paint a screen before Next finishes mounting its route. Payee captures use a trial Back click to wait for stable geometry without pressing the control. Playwright's screenshot animation option does not stop Motion's JavaScript slide. Month's Transactions region includes its empty state. Payee uses Payee Transactions. Trends uses group Months or its empty state. Emails waits for Inbound Emails and its last-email lead.
- Next 16.3.8 mounts its indicator and error overlay in the same `nextjs-portal` open shadow root. Outer-document CSS cannot select the indicator inside that root. Before each screenshot, inspect the root for `[data-nextjs-dialog]`, `[data-nextjs-dialog-overlay]`, `[data-next-badge][data-error="true"]`, `[data-issues]`, and a positive `[data-issues-count]`. These selectors come from `node_modules/next/dist/compiled/next-devtools/index.js`; review them after a Next upgrade. An issue or inaccessible shadow root fails the drive. Only after those checks pass does capture hide the portal host and assert `display: none`. It removes the style in `finally`, checks errors and issues again, and deletes the PNG if that check fails. The overlay stays visible between captures. Action records include `devIndicatorHidden: true`. This changes only the verification browser, without a Next config edit.
- The Nota run observed `/icon.svg` requests and no `/favicon.ico` requests or favicon console noise. The old favicon 404 exception was removed after that observation. Every console.error now fails. `iconRequests` records the observed icon paths; `consoleNoise` remains empty.

## Helpers

All commands run from the repo root:

```sh
.claude/skills/verify/scripts/launch.mjs "$RUN_ID"
.claude/skills/verify/scripts/doctor.mjs "$RUN_ID"
.claude/skills/verify/scripts/sign-in.mjs "$RUN_ID"
.claude/skills/verify/scripts/drive.mjs "$RUN_ID" all
.claude/skills/verify/scripts/cleanup.mjs "$RUN_ID"
```

The executable helpers share `lib/runtime.mjs` and `lib/seed.mjs`. Launch owns seeding; neither library is a separate command. See [the feature map](features/README.md) before choosing a focused drive. Use `/maintain-verification-skill` when routes, labels, data rules, or dependencies change.
