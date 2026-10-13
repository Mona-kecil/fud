# fud verification map

This map drives Nota through the real app, local Convex, and a WorkOS Staging Owner session. Read [SKILL.md](../SKILL.md), then each recipe under review.

## Preconditions

- Run Launch, Doctor, and Sign-in with one fresh run id.
- Use only the app and backend URLs from Launch.
- The seed spans thirteen Jakarta months. Lantern Market has thirteen Transaction months. Kopi Orbit starts Not grouped with a Food & drink Group Suggestion.
- Current Spent is Rp 3.252.000: Everyday Rp 202.000 plus Big Payments Rp 3.050.000. My accounts Rp 2.000.000 and USD 12.50 count toward neither total.
- Mobile uses 430×932 at scale factor two with touch. Desktop uses a separate 1440×900 context at scale factor one with no mobile or touch emulation.
- Keep cookies, env values, and raw logs in private scratch. Evidence lives in `.verify/evidence/$RUN_ID/`.

## Driving conventions

- `all` runs every mode below. Each mode also runs the unchanged three signed-out route checks, a signed-in backend check, and Owner refusal and restoration.
- Reset Month between features. Restore Usual after Groups and Not grouped after Group confirmation.
- Use roles, accessible names, and routes. Nota's Transaction, Big Payment, and Repeating Payment rows are buttons that open Payees.
- Scope Transactions and Payee Transactions by their named regions. Scope unnamed slips by their H2. Use navigation Sections for mobile tabs and the desktop sidebar.
- Pair every PNG with an ARIA snapshot and action record. Inspect every clean-run PNG.
- Require `clientErrors: []` and no Next overlay issues. Capture hides only a healthy Next indicator and restores it after the screenshot.
- Keep the Owner refusal screen out of screenshots. It prints the sign-in id.
- Run Cleanup after every attempt, including failures. Keep evidence.

## Features and modes

- [Signed out](signed-out.md): `signed-out`; three private routes, no seed data or backend connection.
- [Month](month.md): `month`; sentence lead, totals, Pace, Transaction rows, Group filter, navigation.
- [Groups view](groups-view.md): `groups-view`; Blocks, reload, server Flight prop, localStorage, cookie, restore Usual.
- [Trends](trends.md): `trends`; lead, twelve bar buttons, changing readout, same-day Usual, Month returns.
- [Payee](payee.md): `payee`; three to nine months, focus, sticky Back, Repeating Payments, chart links.
- [Group Suggestion](group-suggestion.md): `group-suggestion`; Other Group and Change, confirm, reload, stored Group, removal.
- [Big Payments](big-payments.md): `big-payments`; four rows and all four Payee routes.
- [Emails](emails.md): `emails`; last-email lead, unknown-format count, real rows, client health.
- [Desktop](desktop.md): `desktop`; sidebar Month → Trends → Emails at 1440×900.
- [Not found](not-found.md): `not-found`; valid-session unknown path returns HTTP 404.

## Evidence

Each recipe lists its PNGs. Every PNG has a matching `.aria.txt` file. A full run also requires `launch.json`, `doctor.json`, `seed.json`, `actions.jsonl`, `drive-all.json`, and `cleanup.json`. The drive JSON records backend totals, Group persistence, Trends readouts, Payee counts and focus, Emails, desktop settings, unknown-route status, and Owner restoration.

The Groups reload proof reads `initialView: blocks` from server response Flight HTML before checking the loaded radio. The Owner gate renders before live data, so this is a server-prop check, not a claim that live Group tiles render on the server.

Report each command and exit code. Report failed entry points with their attempted command and unmet precondition. A different path does not verify a skip. The probe must exit one with verify-probe; the clean run must exit zero with no client errors.

## Recipe contract

Each feature has an H1 and a paragraph about user behavior. Four H2s list sub-features, user entry points, exact harness actions and results, and gotchas.
