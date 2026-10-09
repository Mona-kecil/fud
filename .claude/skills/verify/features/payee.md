# Payee page

The Payee page shows one Payee's Group, Spent, payment count, average IDR debit, dates, monthly bars, and Transactions. It starts with three newest months that contain Transactions. Show earlier payments adds six months and focuses the first new month.

## Sub-features

- `payee-open` opens a Payee from a Month row and its direct route.
- `payee-start` starts with three Transaction months.
- `payee-reveal` adds six earlier months and moves focus to the first new heading.
- `payee-month-link` opens a revealed Transaction month.
- `payee-return` returns to the month in the URL and resets the reveal on a new visit.

## How to get to it (user POV)

- Choose a Payee name from Month Transactions, Big payments, or Repeating payments.
- Open `/payee?name=LANTERN%20MARKET&month=YYYY-MM` after sign-in.
- Choose a Transaction month or chart month to open that Month screen.
- Choose the return month above the Payee name.

## Driving it with Playwright

Preconditions:

- Launch, Doctor, and Sign-in have passed. LANTERN MARKET has thirteen Transaction months.

- **Run.** Execute `.claude/skills/verify/scripts/drive.mjs "$RUN_ID" payee`.
- **Open.** In Month region `Transactions`, click `getByRole('link', { name: /Lantern Market/ }).first()`. The Payee heading is Lantern Market. Region `Payee Transactions` contains exactly three level-2 month headings.
- **Reveal.** `page.getByRole('button', { name: 'Show earlier payments', exact: true }).click()` increases those headings to nine. The month three months before today receives focus. The helper captures before and after the click.
- **Month.** Click the link in that first new month heading. The Month screen opens the chosen month.
- **Direct and return.** `page.goto(appUrl + '/payee?name=LANTERN%20MARKET&month=' + month)` starts at three Transaction months again. Click the link in navigation `Return to spending month`; its route and heading return to the current month.
- **Repeating and chart.** In Month region `Repeating payments`, click link Cedar Rent. Its Payee heading appears. In list `Spent each month`, click the current month's named link; the Month screen returns.
- **Proof.** `payee-before.png`, `payee-after.png`, `payee-repeating.png`, ARIA snapshots, and action records show the reveal, focus, Repeating Payment entry, and month links. Big payments mode covers its Payee entry; Group suggestion mode covers Change.

## Gotchas

- Count headings inside Payee Transactions. The twelve-month chart is separate from the reveal.
- The URL uses the Payee key, including uppercase names and `GRAB` for Grab charges.
- Fud title-cases these uppercase fixture names in the UI: the LANTERN MARKET key renders as Lantern Market. Signed-out Next response HTML reflects a requested Payee key in Flight route data; the visible signed-out view must contain no seed names or amounts and must not connect to the backend.
- A Payee's first Transaction can be older than the twelve-month chart. It still appears in revealed Transaction history.
- My accounts labels totals Moved · not counted and its chart Moved each month. Foreign-currency Payees label IDR-only totals.
- Big payments is a separate entry into the Payee page. Use the full run or its focused mode to prove that entry too.
