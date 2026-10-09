# fud verification map

This directory is the maintained source for fud's mobile web verification. Read the index, then the feature recipe. The commands drive the real app and local backend with a WorkOS Staging session that passes the Owner gate.

## Baseline preconditions

- Run Launch, Doctor, and Sign-in from [SKILL.md](../SKILL.md) with one fresh `RUN_ID`.
- Use the app and backend URLs printed by Launch. Never drive another instance.
- The seed spans thirteen Jakarta months ending today. `LANTERN MARKET` spans thirteen Transaction months. `KOPI ORBIT` starts Not grouped with a Food & drink Group Suggestion.
- Current-month Spent is Rp 3,252,000: Everyday Rp 202,000 plus Big Payments Rp 3,050,000. My accounts Rp 2,000,000 and USD 12.50 count toward neither total.
- Evidence goes to `.verify/evidence/$RUN_ID/`; cookies and logs stay in private scratch.

## Driving conventions

- Start each recipe with baseline seed state. The drive resets the Month screen between features.
- Use the executable `drive.mjs` modes below. Each recipe names the Playwright locator used by that mode.
- Prefer roles, accessible names, and routes over coordinates. Scope duplicate Payee links to `Transactions` or `Big payments`.
- Group confirmation restores Not grouped through `Remove group`. Launch a fresh run if another mutation changed the seed.
- Use 430×932 at scale factor 2. Review PNGs alongside ARIA snapshots.

## Proof and skip reporting

- Capture the action, route, and result with the feature id in `actions.jsonl`.
- Pair UI screenshots with ARIA snapshots. Keep fud visible.
- Confirm mutations by reload and a second read of the stored Group.
- Record commands, status codes, exit codes, and backend URL. Do not include secrets or storage state.
- Report failed or skipped entry points with their attempted command and unmet precondition. A different path does not verify a skip.
- Run Cleanup after each attempt. Keep the evidence.

## Feature entry contract

Each feature starts with an H1 and a paragraph about user behavior. Its four H2s list sub-feature ids, user entry points, exact harness actions and observable results, and gotchas.

## Features

- [Month screen](month.md): totals, Group filters, Transaction labels, month navigation.
- [Trends](trends.md): twelve-month bars, same-day Usual, month links.
- [Payee page](payee.md): three-month start, six-month reveal, focus, route and return links.
- [Group suggestion](group-suggestion.md): Month prompt, Payee Change, confirmation, persistence, removal.
- [Big payments](big-payments.md): Group and amount rules, isolated list, Payee links.
