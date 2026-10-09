# Big payments

The Month screen separates Big Payments from Everyday. The Big payments list opens the Payee page for each row while keeping its return month.

## Sub-features

- `big-groups` includes Rent, Education, and Travel below the amount threshold.
- `big-amount` includes a Shopping debit of Rp 800,000 or more.
- `big-exclusions` excludes My accounts and foreign currency.
- `big-payee` opens a Payee from the Big payments list.

## How to get to it (user POV)

- Open the current Month screen and scroll to Big payments.
- Choose a Payee row in that list to open its Payee page.

## Driving it with Playwright

Preconditions:

- Launch, Doctor, and Sign-in have passed. Current month has four Big Payments.

- **Run.** Execute `.claude/skills/verify/scripts/drive.mjs "$RUN_ID" big-payments`.
- **List.** `page.getByRole('region', { name: 'Big payments', exact: true })` contains four links: CEDAR RENT Rp 750,000, COMET SCHOOL Rp 350,000, PAPER HOTEL Rp 450,000, and MARBLE DESK Rp 1,500,000. Big totals Rp 3,050,000.
- **Exclusions.** The authenticated public Month query must keep Everyday at Rp 202,000 and Spent at Rp 3,252,000. The Rp 2,000,000 My accounts transfer and USD 12.50 never enter Big.
- **Open.** Within Big payments, `getByRole('link', { name: /Marble Desk/ }).click()` opens heading Marble Desk and `/payee?name=MARBLE%20DESK&month=YYYY-MM`.
- **Proof.** `big-payments.png`, `big-payment-payee.png`, ARIA snapshots, and authenticated Month totals record the list, rule cases, and Payee entry.

## Gotchas

- The amount threshold is Rp 800,000 or more (`amountMinor >= 80_000_000`). Stored IDR amounts use hundredths.
- Rent, Education, and Travel count as Big regardless of amount. Credits use the same rule and reduce Big.
- Big rows also appear in Transactions. Scope selectors to the Big payments region.
- This seed proves debit inclusion and exclusions. It does not prove a Big Payment credit or the exact-threshold boundary.
