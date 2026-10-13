# Emails

Emails leads with the last received email and a count of unknown formats. It lists the latest fifty Inbound Emails.

## Sub-features

- `emails-route`: signed-in /emails returns HTTP 200.
- `emails-lead`: last-email copy and unknown-format count.
- `emails-rows`: fictional Inbound Emails match the public query.
- `emails-health`: no client errors or Next issues.

## How to get to it (user POV)

- Choose Emails in Sections or open `/emails`.

## Driving it with Playwright

Launch, Doctor, and Sign-in must pass with a fresh run id. Use the fictional seed.

Run `.claude/skills/verify/scripts/drive.mjs "$RUN_ID" emails`.

- Require HTTP 200, heading Inbound Emails, and text beginning Last email.
- Read the real inboundEmails:recent query. Require the lead to count its unknown-format fixture rows and the list item count to match.
- Capture `emails.png` with its ARIA file. Require clientErrors empty before and after capture.
- Desktop mode also reaches this screen through the sidebar.

## Gotchas

- Fixture emails have unrecognized Parse Status. This proves rendering, not Parser or Gmail Sync behavior.
- Latest received time comes from the live backend. The age copy changes with time.
