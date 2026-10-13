# Signed out

Signed-out routes show Continue with Google. They expose no fictional data and open no local backend connection.

## Sub-features

- `signed-out-routes`: Month, Trends, and Payee each return HTTP 200.
- `signed-out-private`: visible text and response HTML contain no seed data, apart from the requested Payee key reflected in Flight.
- `signed-out-backend`: no WebSocket connects to the local Convex port.

## How to get to it (user POV)

- Open `/`, `/trends`, or `/payee?name=LANTERN%20MARKET` without a session.

## Driving it with Playwright

Launch, Doctor, and Sign-in must pass with a fresh run id. Use the fictional seed.

Run `.claude/skills/verify/scripts/drive.mjs "$RUN_ID" signed-out`.

- The mode keeps the original three-route loop and seed-string assertions.
- Wait for `getByRole('link', { name: /Continue with Google/ })` on every route.
- Capture `signed-out-month.png`, `signed-out-trends.png`, and `signed-out-payee.png` with matching ARIA files. Record route status and backend connection count in the drive JSON.

## Gotchas

- Every mode runs these checks before signed-in work. The focused mode also proves the signed-in backend and Owner refusal and restoration.
- Next reflects the caller-supplied Payee key in Flight HTML. This is allowed only for that exact request key.
