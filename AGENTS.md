# Working in fud

Use Node 24 and pnpm 10.28.2. Use pnpm's global store; never put a store inside the repo.

Commands:

- `pnpm install --frozen-lockfile`
- `pnpm dev` runs SvelteKit and the API Worker together.
- `pnpm build`
- `pnpm typecheck` — app and Workers
- `pnpm lint`
- `pnpm test`
- `pnpm check:web` checks the web Worker bundle.
- `pnpm check:platform` checks built SSR and authentication in local Workers.
- `pnpm build:cloudflare` runs the frozen install and all deployment checks.
- `pnpm preview:web` verifies Cloudflare Access before it uploads a branch Preview.
- `pnpm format`
- `pnpm db:local` — apply local D1 migrations
- `pnpm exec wrangler deploy --dry-run` — backend bundle check

Load the skills in `.agents/skills` (emil-design-eng, mobile-native, animate, review-animations, and others) before UI or animation work.

Use CONTEXT.md terms. Each signed-in person is the Owner of one private record. Derive the Owner from the verified WorkOS token; scope every private read and write by that identity. Keep Parser functions pure. Test each Parser with fixtures that keep the bank's markup and replace every personal value. Gmail imports must search supported sources before fetching metadata, admit exact sender/subject/date/size before fetching bodies, and discard all bodies after parsing. Deduplicate within D1 by Owner, mailbox and Gmail message id; scope Transaction references by Owner. Ingestion writes must check the live Gmail connection generation inside the D1 batch. Keep OAuth tokens encrypted on the server. Never log tokens, OAuth callback queries or email content.

Never commit secrets. Keep credentials in local env files or the service's settings. Do not change `.agents/`, `.claude/`, or `skills-lock.json` during app work.

Write in Hemingway style. Limit adverbs. Use strong verbs and nouns. Describe actions and details; do not summarize emotions, feelings, or conclusions for the reader. Comments explain a non-obvious why.

## UI and implementation decisions

- Cut taglines, redundant helper text, and secondary labels. If a screen needs explanatory copy to make sense, fix the layout. Retain permission disclosures, actionable errors, and accessible labels.
- Choose solutions that improve the user experience (UX), developer experience (DX), and agent experience (AX) together. Preserve existing behavior and run the checks needed to catch regressions.

Use the installed SvelteKit version's documentation before changing routing or deployment code. SvelteKit 3 uses `vite.config.ts`, server load functions, and `goto` with shallow navigation. Keep browser state per mounted Owner. Never put private request state in a module singleton.
