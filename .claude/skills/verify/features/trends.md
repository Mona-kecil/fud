# Trends

Trends shows Everyday and Big Payments for the twelve months ending in the current Jakarta month, then Spent by Group. The current month and its Usual compare through the same day.

## Sub-features

- `trends-window` shows twelve month bars with the current month marked so far.
- `trends-usual` shows Usual by today's date for a partial month.
- `trends-month-link` opens a month from its bar.
- `trends-return` returns to the month carried in the route.

## How to get to it (user POV)

- Choose Trends across months on the Month screen.
- Open `/trends?month=YYYY-MM` after sign-in.
- Choose a month bar to open that Month screen; choose the return month link above Trends to go back.

## Driving it with Playwright

Preconditions:

- Launch, Doctor, and Sign-in have passed. Six prior months have Transactions; the seed also has thirteen months of history.

- **Run.** Execute `.claude/skills/verify/scripts/drive.mjs "$RUN_ID" trends`.
- **Open.** `page.getByRole('link', { name: /Trends across months/ }).click()` opens `/trends?month=YYYY-MM` and heading `Trends`. List `Monthly Spent` contains twelve links.
- **Compare.** Scope a list item by `getByRole('heading', { name: 'Groceries', exact: true })`, then wait for `getByText(/^Usual by /)`. The public Trends query must match the independent seed median through today's Jakarta day across six prior months. Each prior month has a Rp 900,000 charge on day 28; before that day, Usual excludes it while the past-month bars include it.
- **Month link.** In `getByRole('list', { name: 'Monthly Spent', exact: true })`, click the previous month's accessible link, which starts with its full month and year. The Month heading and route change to that month.
- **Direct and return.** `page.goto(appUrl + '/trends?month=' + month)` opens the signed-in route. Click the link inside navigation `Return to spending month`; the Month screen returns to the month from the route.
- **Proof.** `trends-usual.png`, `trends-direct.png`, ARIA snapshots, and `drive-trends.json` or `drive-all.json` record the Usual amount, six prior months, both entries, and the month links.

## Gotchas

- Usual is a median, with at least three prior months that have Transactions. A counted month without a Group contributes zero.
- Day comparison caps at the prior month's length. On today's month-end, the label becomes Usual and the comparison uses complete prior months.
- Past-month bars keep full-month Spent. The current bar stops at today. My accounts does not appear in counted Groups.
- The chart starts scrolled to the newest month. Use its named links; do not click bar coordinates.
