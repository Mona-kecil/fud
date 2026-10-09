# Month screen

The Month screen shows Spent, Everyday, Big Payments, Pace, Groups, and Transactions for a Jakarta calendar month. The Owner can move between months and filter Transactions by Group.

## Sub-features

- `month-totals` shows Spent as Everyday plus Big Payments.
- `month-labels` shows a Grab Trip label and a foreign-currency row.
- `month-filter` filters My accounts apart from counted spending and restores Show all.
- `month-navigation` changes the route and heading through Previous month and Next month.

## How to get to it (user POV)

- Open `/` or `/?month=YYYY-MM` after sign-in.
- Choose Previous month or Next month in Spending month.
- Return from Trends or a Payee page, or open one of their month links.

## Driving it with Playwright

Preconditions:

- Launch, Doctor, and Sign-in have passed. The seed has not changed.

- **Run.** Execute `.claude/skills/verify/scripts/drive.mjs "$RUN_ID" month`.
- **Open.** `page.goto(appUrl + '/?month=' + month)` shows the month heading and seeded `getByRole('region', { name: 'Transactions', exact: true })`. Spent is Rp 3,252,000; Everyday is Rp 202,000; Big Payments is Rp 3,050,000.
- **Labels.** In Transactions, `getByRole('link', { name: /Demo Station → Paper Garden/ })` shows the Grab Trip label; `getByRole('link', { name: /Cloud Atlas/ })` shows USD 12.50.
- **Filter.** `page.getByRole('button', { name: /Not counted · My accounts/ }).click()` leaves one transfer in Transactions. `getByRole('button', { name: 'Show all', exact: true }).click()` restores rows.
- **Navigate.** `getByRole('button', { name: 'Previous month', exact: true }).click()` changes the month heading and `month` URL parameter. Next month returns to the current month and becomes disabled.
- **Proof.** `month.png`, `month-my-accounts.png`, `month-previous.png`, their ARIA snapshots, and action records show the paths. Payee and Trends modes cover their Month return links.

## Gotchas

- Jakarta sets month and day boundaries. Restart if the date changes during the run.
- My accounts and foreign currencies do not count toward Spent, Everyday, or Big Payments.
- A Payee can appear in Transactions, Big payments, and Repeating payments. Scope its link by region.
- Next's `.next/dev/lock` belongs to its working tree. A temp app copy gives this run its own lock and generated files; port 3000 stays apart.
- Launch uses `next dev --webpack`. The checkout sets Turbopack's filesystem root to its working directory; Turbopack rejects this temp tree's node_modules symlink because the target lies outside that root. Webpack keeps the copied config and uses the symlink.
- Chrome's mobile viewport does not prove phone hardware or Safari behavior.
