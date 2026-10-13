# Big Payments

Month has a Big Payments slip with four fictional rows. Each named row opens its Payee and carries the return month.

## Sub-features

- `big-groups`: Rent, Education, and Travel qualify below the amount threshold.
- `big-amount`: Shopping qualifies at Rp 800.000 or more.
- `big-exclusions`: My accounts and foreign currency stay outside counted totals.
- `big-payees`: all four rows open their Payee routes.

## How to get to it (user POV)

- On Month, scroll to the Big Payments slip.
- Choose a named row to open the Payee.

## Driving it with Playwright

Launch, Doctor, and Sign-in must pass with a fresh run id. Use the fictional seed.

Run `.claude/skills/verify/scripts/drive.mjs "$RUN_ID" big-payments`.

- Scope `locator('section')` by heading Big Payments. Require four buttons.
- Require Cedar Rent Rp 750.000, Comet School Rp 350.000, Paper Hotel Rp 450.000, and Marble Desk Rp 1.500.000. Require the slip total Rp 3.050.000.
- Open each button from a fresh Month view. Require its Payee heading, `name` key, and `month` parameter. Record each route.
- Use the authenticated public Month query to require Everyday Rp 202.000 and Spent Rp 3.252.000. This keeps the Rp 2.000.000 transfer and USD 12.50 outside Big Payments.
- Capture `big-payments.png` and `big-payment-payee.png` for the list and Marble Desk. Pair ARIA files and route records.

## Gotchas

- The slip is an unnamed section with an H2. It has no Big payments region.
- Nota opens Payees through buttons. The same rows also appear in Transactions; scope by the slip heading.
- This seed does not prove a Big Payment credit or the exact-threshold boundary.
