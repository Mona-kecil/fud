# Working in fud

Use Node 24 and pnpm 10.28.2. Use pnpm's global store; never put a store inside the repo.

Commands:

- `pnpm install --frozen-lockfile`
- `pnpm dev` — Next and Convex together
- `pnpm build`
- `pnpm typecheck` — app and Convex
- `pnpm lint`
- `pnpm test`
- `pnpm format`
- `CONVEX_AGENT_MODE=anonymous npx convex dev --once` — local backend check

Load the skills in `.agents/skills` (emil-design-eng, mobile-native, animate, review-animations, and others) before UI or animation work.

Use CONTEXT.md terms. Keep one Owner. Every public query and mutation must use the shared Owner gate. Keep Parser functions pure. Test each Parser with fixtures that keep the bank's markup and replace every personal value. Validate Inbound Emails at the HTTP boundary and deduplicate on Gmail message id within the mutation. Keep `convex/_generated` in the repo; regenerate it with the Convex CLI.

Never commit secrets. Keep credentials in local env files or the service's settings. Do not change `.agents/`, `.claude/`, or `skills-lock.json` during app work.

Write in Hemingway style. Limit adverbs. Use strong verbs and nouns. Describe actions and details; do not summarize emotions, feelings, or conclusions for the reader. Comments explain a non-obvious why.

<!-- BEGIN:nextjs-agent-rules -->

# This is NOT the Next.js you know

This version has breaking changes — APIs, conventions, and file structure may all differ from your training data. Read the relevant guide in `node_modules/next/dist/docs/` (resolved from this file's directory; in monorepos the `next` package may not be visible from the repo root) before writing any code. Heed deprecation notices.

This block is written and re-added by `next dev` — verify at `node_modules/next/dist/server/lib/generate-agent-files.js`. Removing it from a diff only re-creates the uncommitted change; committing it with your work keeps the tree clean.

<!-- END:nextjs-agent-rules -->
