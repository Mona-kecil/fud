# Payee page

A Payee opens over Month. Its sticky Back bar returns to Month. History starts at three occupied months and reveals six more.

## Sub-features

- `payee-entry`: Month Transaction row and direct route.
- `payee-reveal`: three to nine Transaction months.
- `payee-focus`: first new month heading receives focus.
- `payee-month`: revealed heading link opens Month.
- `payee-back`: sticky Back control and direct-route reset.
- `payee-repeating`: Repeating Payments entry and chart month link.

## How to get to it (user POV)

- Choose Lantern Market in Month Transactions.
- Open `/payee?name=LANTERN%20MARKET&month=YYYY-MM`.
- Choose Show earlier payments, a Transaction month link, or Back.
- Choose Cedar Rent in Repeating Payments; choose a Spent each month link.

## Driving it with Playwright

Launch, Doctor, and Sign-in must pass with a fresh run id. Use the fictional seed.

Run `.claude/skills/verify/scripts/drive.mjs "$RUN_ID" payee`.

- Click the Lantern Market button in region Transactions. Wait for heading Lantern Market and region Payee Transactions.
- Count level-2 headings inside Payee Transactions: three before and nine after button Show earlier payments.
- The first new heading includes the month and payment count. Match its month prefix and require it to equal document.activeElement.
- Click the link inside that heading. Require the revealed Month route. Open the direct Payee route and require three months again.
- Use button Back. Its parent must have computed position sticky. Click it and require the original Month route and heading.
- Scope Repeating Payments by its H2 and click its Cedar Rent button. In list Spent each month, click the current-month link and require Month.
- Capture `payee-before.png`, `payee-after.png`, and `payee-repeating.png` with ARIA files. Record counts, focused month, and sticky Back.

## Gotchas

- Count history headings inside Payee Transactions. The chart is separate.
- Heading accessible names include the payment count. Match a month prefix, not the month alone.
- The desktop Payee panel uses Close Payee. This recipe drives the mobile Back control.
