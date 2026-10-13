# Group Suggestion

Kopi Orbit starts Not grouped. The Group sheet offers Food & drink. Confirming it assigns the Group to every Transaction for this Payee.

## Sub-features

- `suggestion-month`: Needs a Group Other Group entry.
- `suggestion-payee`: Payee Change entry.
- `suggestion-close`: Escape leaves the Group unchanged.
- `suggestion-confirm`: confirm, reload, and stored Group read.
- `suggestion-remove`: remove and restore Not grouped.

## How to get to it (user POV)

- On Month, find Needs a Group and choose Other Group for Kopi Orbit.
- Open Kopi Orbit from Transactions and choose Change.
- Choose Food & drink · Suggested, or press Escape to close.
- After assignment, choose Change and Remove group.

## Driving it with Playwright

Launch, Doctor, and Sign-in must pass with a fresh run id. Use the fictional seed.

Run `.claude/skills/verify/scripts/drive.mjs "$RUN_ID" group-suggestion`.

- Scope the Month section by heading Needs a Group. Click Other Group. Require dialog Kopi Orbit and button Food & drink · Suggested.
- Capture the Month sheet. Press Escape and wait for detachment. Require no Group assignment.
- Click the Kopi Orbit button in Transactions, then Change. Require the same named dialog, suggestion, and all-time amount.
- Click Food & drink · Suggested and wait for detachment. Reload. Scope the Payee section by its Change button and require Food & drink.
- Read the real local payees table through the Convex CLI. Require Kopi Orbit stored group food. Record the read separately from the UI assertion.
- Click Change and Remove group. Reload and require Not grouped. Require no Kopi Orbit row in payees.
- Capture `group-suggestion.png`, `group-payee-suggestion.png`, and `group-confirmed.png` with ARIA files. Record confirmation and restoration.

## Gotchas

- The old no-group prompt and Close group choices button are gone. Nota uses Other Group and Escape.
- Add to Food & drink is a separate direct-confirmation control. This recipe confirms through the sheet to retain the existing suggestion contract.
- Do not reload before the mutation has settled. Restore Not grouped before later checks.
