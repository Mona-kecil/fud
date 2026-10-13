# Month screen

Month leads with the Everyday comparison. Its totals slip shows Everyday, Big Payments, and Spent. Pace, Groups, and Transactions follow.

## Sub-features

- `month-lead`: the seeded Everyday comparison through today.
- `month-totals`: Everyday Rp 202.000, Big Payments Rp 3.050.000, Spent Rp 3.252.000.
- `month-labels`: Grab Trip label and foreign-currency row.
- `month-filter`: Groceries filter and Show all.
- `month-navigation`: previous and next month, route and heading.

## How to get to it (user POV)

- Open `/` or `/?month=YYYY-MM`.
- Choose Previous month or Next month in Spending month.
- Choose a Group row to filter Transactions. Choose Show all to restore them.
- Choose a Transaction row to open its Payee.

## Driving it with Playwright

Launch, Doctor, and Sign-in must pass with a fresh run id. Use the fictional seed.

Run `.claude/skills/verify/scripts/drive.mjs "$RUN_ID" month`.

- Wait for `getByText(/^Spent so far in /)` and region `Transactions` with a Lantern Market button.
- Scope totals to the section containing `Spent so far in <month>`. Assert all three rendered amounts and the public Month query.
- Match the exact Everyday sentence from the seeded amount and public usual. On 13 Oct it reads `Everyday runs Rp 68.500 above usual by 13 Oct.` Wait for heading Pace.
- In region Transactions, require buttons matching `/Demo Station → Paper Garden/` and `/Cloud Atlas/i`.
- Scope Groups to `locator('section').filter({ has: getByRole('heading', { name: 'Groups', exact: true }) })`. Click its Groceries button. Require one debit and one refund in Transactions. Click Transactions' Show all.
- Click buttons Previous month and Next month. Require the expected heading and `month` route parameter. Next month must be disabled in the current month.
- Capture `month.png`, `month-groceries.png`, and `month-previous.png` with ARIA files. Open the Lantern Market Transaction button, require its Payee route, then use Back to return. Record that action.

## Gotchas

- Nota uses buttons for Transaction rows. They open real Payee routes; they are not anchors.
- My accounts appears as a note in Groups. It has no filter control there. The backend totals and Transaction row prove its exclusion.
- Jakarta sets date and month boundaries. Restart if the date changes.
