# Group suggestion

A Not grouped Payee can show a proposed Group above the Group choices. The Owner confirms it through the suggestion button. Fud applies that choice to every Transaction for the Payee.

## Sub-features

- `suggestion-month` opens the suggestion from the Month no-group prompt.
- `suggestion-payee` opens the same suggestion through Payee Change.
- `suggestion-close` closes without assigning a Group.
- `suggestion-confirm` persists the proposed Group and removes Not grouped.
- `suggestion-remove` removes the Group and restores the seed.

## How to get to it (user POV)

- On Month, choose 1 payee this month has no group.
- On the KOPI ORBIT Payee page, choose Change.
- In the sheet, choose Food & drink · Suggested to confirm, Close group choices to leave, or Remove group after assignment.

## Driving it with Playwright

Preconditions:

- Launch, Doctor, and Sign-in have passed. KOPI ORBIT is Not grouped; its Group Suggestion is Food & drink.

- **Run.** Execute `.claude/skills/verify/scripts/drive.mjs "$RUN_ID" group-suggestion`.
- **Month entry.** `page.getByRole('button', { name: /1 payee this month has no group/ }).click()` opens `getByRole('dialog', { name: 'Kopi Orbit', exact: true })`. Its `getByRole('button', { name: 'Food & drink · Suggested', exact: true })` appears above the ordered choices.
- **Close.** Click `Close group choices`; the dialog disappears without confirmation.
- **Payee entry.** Open KOPI ORBIT from Month Transactions and click `Change`. The same dialog and suggestion appear, with an all-time amount.
- **Confirm.** Click `Food & drink · Suggested`, wait for the dialog to disappear, and reload. The Payee Group reads Food & drink. The helper reads the stored Payee's Group through the local backend CLI and requires `food`.
- **Restore.** Click Change, then Remove group, and reload. The Payee reads Not grouped and the stored Group row is gone.
- **Proof.** `group-suggestion.png`, `group-payee-suggestion.png`, `group-confirmed.png`, ARIA snapshots, and a stored Group action record cover both entries and persistence.

## Gotchas

- Opening a suggestion does not assign it. The Owner must press the suggestion or a Group choice.
- Grouped Payees cast one vote each through shared words; ties or no votes use merchant keywords. My accounts casts no vote.
- A Group change applies to all Transactions for that Payee, so reload a second view before claiming persistence.
- Restore Not grouped through the UI before the Owner negative check or a second focused run.
