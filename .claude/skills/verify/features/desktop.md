# Desktop sidebar

The desktop layout shows fud and a sidebar with Month, Trends, and Emails. Each link changes the screen in place.

## Sub-features

- `desktop-context`: 1440×900, scale factor one, non-mobile, no touch.
- `desktop-month`: sidebar Month and active link.
- `desktop-trends`: sidebar Trends and active link.
- `desktop-emails`: sidebar Emails and active link.

## How to get to it (user POV)

- Open Month in a desktop browser. Choose Month, Trends, then Emails in the sidebar.

## Driving it with Playwright

Launch, Doctor, and Sign-in must pass with a fresh run id. Use the fictional seed.

Run `.claude/skills/verify/scripts/drive.mjs "$RUN_ID" desktop`.

- Create a separate signed-in context at 1440×900 with isMobile false and hasTouch false. Keep the shared client-error collector and Next checks.
- Require the viewport size and fine pointer. Wait for navigation Sections with visible fud.
- Click its exact links Month, Trends, and Emails in that order. Require the expected route, loaded content, and aria-current page.
- Capture `desktop-month.png`, `desktop-trends.png`, and `desktop-emails.png` with ARIA files. Close the context before the Owner check.

## Gotchas

- The code uses a 900px media query. The recipe uses 1440px and does not claim the precise breakpoint.
- Resizing a mobile context would leave mobile and touch settings in place. Use a separate non-mobile context.
