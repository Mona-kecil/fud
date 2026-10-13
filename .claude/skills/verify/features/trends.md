# Trends

Trends leads with a Group comparison. Its Months bars change a readout. Groups against usual follows.

## Sub-features

- `trends-lead`: the seed leads with Shopping above its zero usual.
- `trends-bars`: twelve named buttons and the current-month readout.
- `trends-pick`: selecting the previous bar changes the readout and pressed state.
- `trends-usual`: Groceries compares the same Jakarta day across six prior months.
- `trends-month`: Open month button and Sections Month link return to Month.

## How to get to it (user POV)

- Choose Trends in the Sections tab bar or desktop sidebar.
- Open `/trends?month=YYYY-MM`.
- Pick a Months bar, then choose Open <month>. Choose Month in Sections to return.

## Driving it with Playwright

Launch, Doctor, and Sign-in must pass with a fresh run id. Use the fictional seed.

Run `.claude/skills/verify/scripts/drive.mjs "$RUN_ID" trends`.

- Use navigation Sections and link Trends. Wait for group Months, not the removed Monthly Spent list.
- Require the Shopping lead and twelve buttons inside Months. Buttons name the full month and year, optional so far, and Spent.
- Scope the readout to `[aria-live="polite"]` inside the section headed Spent each month. Require the current month and Rp 3.252.000.
- Scope the section by heading Groups against usual. Its Groceries button shows Usual by <date> for a partial month, or Usual at month-end, followed by the seeded median in rupiah.
- Read the public Trends query. Require twelve months and the independent seeded Groceries median through the same day across six prior months.
- Click the previous-month button. Require a changed readout and `aria-pressed="true"`. Click Open <month>; require the Month route and heading.
- Open the direct Trends route. Choose Sections link Month and require the original return month.
- Capture `trends-usual.png`, `trends-against-usual.png`, `trends-picked.png`, and `trends-direct.png` with ARIA files and readout evidence.

## Gotchas

- Bar buttons pick a month. They do not navigate until Open <month>.
- Group rows are buttons, not list items or Group headings.
- Day-28 historical charges count in past bars but stay outside Usual before that day. At month-end Usual uses full months.
