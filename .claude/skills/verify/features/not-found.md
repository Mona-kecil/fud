# Not found

An unknown page with the valid Owner session returns HTTP 404. It must not fail in the shared layout or proxy.

## Sub-features

- `not-found-status`: unknown path returns 404.
- `not-found-body`: Next renders its not-found copy.

## How to get to it (user POV)

- Request a path that has no page while signed in.

## Driving it with Playwright

Launch, Doctor, and Sign-in must pass with a fresh run id. Use the fictional seed.

Run `.claude/skills/verify/scripts/drive.mjs "$RUN_ID" not-found`.

- Use the signed-in browser context request client to GET `/verify-missing-<run-id>`. It carries the same real sealed-session cookie.
- Require status 404 and response text This page could not be found. Record the status, path, and method in the drive JSON and actions.jsonl.
- Keep the browser client-error and Next checks intact. No screenshot is required.

## Gotchas

- The request client keeps the expected HTTP 404 out of browser console.error. It does not mock the route, proxy, session, or response.
- Do not exempt arbitrary 404 console errors from the shared gate.
