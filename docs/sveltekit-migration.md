# SvelteKit migration

Fud moves its web application from Next.js and React to SvelteKit. The existing Worker remains the owner of financial reads, writes, Gmail imports, MCP, and Alerts. The public demo keeps fictional data and browser-local edits.

## Completion checks

- No application import or dependency requires Next.js or React.
- Private pages authenticate the Owner and load records on the server. Tokens never enter page data.
- The API gateway keeps its closed route list, Origin checks, bounded bodies, private cache headers, and Owner-bound push registration.
- Month, Trends, Payee, Email, Settings, onboarding, Group changes, Repeating Payment ends, and the demo retain their behavior.
- Browser snapshots remain scoped by Owner and clear on sign-out or authentication failure.
- The test suite, type checks, lint, production web build, and backend bundle check pass.
- An independent reviewer checks the integrated migration before the PR is called ready.

## Work sequence

1. Capture the current tests and browser behavior before replacing the web layer.
2. Compare designs for page loading and persistent browser state. Save the selected interfaces here.
3. Port the web platform and screens in isolated worktrees. Keep the database and background work unchanged.
4. Integrate the ports and replace framework-specific tests with behavior checks.
5. Run the complete app, inspect mobile and desktop screens, and exercise saves, history, and reloads.
6. Remove obsolete framework files, document deployment, and open a PR with a review guide.

## Throughput checkpoint

The initial scope is 4,664 lines across the React screen components, dashboard controller, and demo, plus the Next routes and framework-specific tests. Platform integration, screen migration, and browser verification are separate work units. The integration check is the critical dependency. Writers use separate worktrees. One parent integrates the results and owns the final checks.

The current baseline passes 620 tests in 24 files. The first test attempt lacked installed dependencies. A frozen install restored the checked-in environment before the successful run.

The existing project verification skill still requires retired Convex files. This migration adds a current browser check outside the protected skill directories. It does not edit `.agents`, `.claude`, or `skills-lock.json`.

## Deployment boundary

The target has a SvelteKit web Worker and the existing `fud-api` Worker. The web Worker owns session cookies, page rendering, and the same-origin gateway. The API Worker verifies the forwarded token and owns D1. No production deployment, database migration, OAuth setting change, or merge is part of this run.

## Review order

Start with the server authentication and gateway changes. Then review page loading and the screen state model. Check the demo and Group sheet against the browser evidence. Finish with deployment configuration and the verification results. The decision trail is `docs/sveltekit-decisions.tsv`.
