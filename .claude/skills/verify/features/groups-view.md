# Groups view

Groups switches between Usual bars and Blocks tiles. It keeps the choice in localStorage and a cookie.

## Sub-features

- `groups-blocks`: choose and capture Blocks.
- `groups-reload`: keep Blocks after a reload and inspect the server-provided view.
- `groups-stores`: localStorage and cookie hold blocks.
- `groups-restore`: return both stores to tally and check Usual.

## How to get to it (user POV)

- On Month, find Groups and its Show Groups as switch.
- Choose Blocks. Reload the page. Choose Usual to restore the default.

## Driving it with Playwright

Launch, Doctor, and Sign-in must pass with a fresh run id. Use the fictional seed.

Run `.claude/skills/verify/scripts/drive.mjs "$RUN_ID" groups-view`.

- Use `getByRole('radiogroup', { name: 'Show Groups as', exact: true })` and radios Usual and Blocks.
- Require Usual checked, then click Blocks. Require Blocks checked and a Shopping tile button.
- Read localStorage key `nota.view` and the context cookie `nota.view`. Both must equal `blocks`.
- Reload and require HTTP 200. Read the reload response HTML, normalize escaped quotes, and require Dashboard Flight prop `"initialView":"blocks"`. Require Blocks checked when the Groups control first loads.
- The Owner gate renders before live query data. The HTML assertion checks its server-provided Dashboard prop; it does not claim server-rendered tiles.
- Capture `groups-blocks.png` and `groups-blocks-reloaded.png` with ARIA files. Record the persistence method in `groupsView` and actions.jsonl.
- Click Usual. Require its checked state and `tally` in both stores.

## Gotchas

- The view ids are tally and blocks. The displayed radio names are Usual and Blocks.
- Do not infer persistence from a click alone. Inspect the reload response and both stores.
- Restoring Usual keeps later recipes at their baseline.
