# fud

fud (Financial Buddy) tracks one owner's money from bank notification emails. It has one Owner, no user table, and no forwarding addresses. Parsers read BCA transaction journals, cash withdrawals and deposits, and KlikBCA debit card purchases and refunds. Other Inbound Emails remain `unrecognized`; an unreadable email of a known layout records a `failed` reason. The home screen shows each month's total Spent, its Everyday and Big Payments split, Groups, and Transactions. The normal amount and Pace track Everyday. Big Payments lists Rent, Education, Travel, and other IDR Transactions of Rp 800,000 or more. Trends shows up to twelve months of Everyday and Big Payments, plus each Group's monthly Spent and usual amount. Each month bar opens that month's record.

Transaction rows, Big Payments, and Repeating Payment names open the Payee page. It shows all that Payee's Transactions, Group, Spent, payment count, average IDR debit, first and latest payment dates, and up to twelve monthly bars. My accounts shows IDR net as not counted. Change opens the Group sheet. The ungrouped prompt opens the sheet for the month's Not grouped Payees. fud suggests Groups from similar Payees, then merchant keywords. The Owner can accept a suggestion or choose a Group from the grid. fud never assigns a Group by itself.

Next.js 16 serves the interface. WorkOS AuthKit signs the Owner in through Google and supplies an access token to Convex. Google Apps Script runs in the Owner's Google account, reads Gmail, and posts Inbound Emails to a Convex HTTP action. Convex deduplicates Gmail message ids and runs the Parser registry within the insertion mutation. Reactive queries update the interface without a reload.

The Owner gate compares `identity.subject` with the Convex env value `OWNER_WORKOS_USER_ID`. WorkOS documents the access token's `sub` as the WorkOS user id; the installed AuthKit `AccessToken` type confirms it. Email and organization claims are not needed. [WorkOS session tokens](https://workos.com/docs/reference/authkit/session-tokens). The two `customJwt` providers follow [Convex's AuthKit configuration](https://docs.convex.dev/auth/authkit/).

## Install and run

Use Node 24 and pnpm 10.28.2. `pnpm store path` must point outside this repo; keep pnpm's global store. Do not set a project `store-dir`.

```sh
pnpm install --frozen-lockfile
sed '/^# Convex env/,$d' .env.example > .env.local
```

`.env.example` groups settings by where they live. Only its first group belongs in Next's `.env.local`. Placeholder values let the signed-out page and build run; they do not enable sign-in.

1. In your WorkOS dashboard, select your AuthKit application. Enable Google under Authentication / Social Login, and disable other sign-in methods for this app. Follow [WorkOS's Google OAuth setup](https://workos.com/docs/integrations/google-oauth) for the Google credentials. Add `http://localhost:3000/callback` as a redirect URI, `http://localhost:3000/sign-in` as the initiate login URI, and `http://localhost:3000` as the default sign-out URI.
2. Fill the Next group in `.env.local` with the WorkOS Client ID, API key, and a cookie password of at least 32 characters. Keep real credentials out of source files. The "Continue with Google" link enters WorkOS's hosted AuthKit flow; Google is the enabled method.
3. For an account-free local backend, run `CONVEX_AGENT_MODE=anonymous npx convex dev --once`. On the first attempt, it may request `WORKOS_CLIENT_ID` in the backend. Set the env values below, then rerun it. The CLI writes local backend selection and URLs to `.env.local`. Use the resulting API URL as `NEXT_PUBLIC_CONVEX_URL`.
4. Set Convex env values on the backend selected by `.env.local`. Replace each angle-bracket placeholder when you run the command:

   ```sh
   npx convex env set WORKOS_CLIENT_ID '<same-client-id-as-Next>'
   npx convex env set INBOUND_EMAIL_SECRET '<chosen-inbound-secret>'
   npx convex env set OWNER_WORKOS_USER_ID '<your-WorkOS-user-id>'
   CONVEX_AGENT_MODE=anonymous npx convex dev --once
   ```

5. Run `pnpm dev`. It starts Next and Convex together. Open `http://localhost:3000`, then sign in with Google. The non-owner screen shows your WorkOS user id for setup. Set `OWNER_WORKOS_USER_ID` to that id in Convex; the gate query updates the interface. `pnpm dev` reuses the selected local backend.
6. A local backend can receive curl requests from your machine. Apps Script runs on Google's servers and needs a reachable `https://<deployment>.convex.site/inbound/email` endpoint from a hosted Convex deployment. Use `.convex.cloud` for the frontend's Convex API URL and `.convex.site` for the Inbound Email endpoint.

The frontend auth adapter ports the wiring from [WorkOS's reference template](https://github.com/workos/template-convex-nextjs-authkit) to Next 16 `proxy.ts`. It uses the installed `useAuth` and `useAccessToken` hooks. No bridge or extra UI library is needed.

Turbopack's root is set to this repo so a parent lockfile does not change its scope. If a restricted environment reports Watchpack `EMFILE` errors, run `WATCHPACK_POLLING=true pnpm dev` to use polling for Next's file watcher.

## Far above Alert

The Owner can turn on one Alert per Jakarta month when Everyday so far reaches Far above usual. Only received Inbound Emails that insert new Transactions check the current month. Copies and reparse send no Alert. The send goes to each subscribed device. Its month is recorded only once VAPID settings and a subscribed device exist; a failed send does not retry it.

Generate a VAPID key pair in your terminal. Keep the private key out of source files:

```sh
npx web-push generate-vapid-keys
npx convex env set VAPID_PUBLIC_KEY '<public-key>'
npx convex env set VAPID_PRIVATE_KEY '<private-key>'
npx convex env set VAPID_SUBJECT 'mailto:<your-email>'
```

Set the same three values on production:

```sh
npx convex env set --prod VAPID_PUBLIC_KEY '<public-key>'
npx convex env set --prod VAPID_PRIVATE_KEY '<private-key>'
npx convex env set --prod VAPID_SUBJECT 'mailto:<your-email>'
```

On an iPhone with iOS 16.4 or later, open fud over HTTPS in Safari, tap Share, then Add to Home Screen. Open fud from that icon and sign in. In Emails, tap **Alert me when far above usual** beside Sign out and allow notifications. On desktop, the control sits under the section links. **Far above Alert on · Turn off** removes this device's subscription. If notifications are blocked, change their permission in Settings, then reopen fud. The client reads the public key from the Owner-gated Convex query; Next needs no VAPID env value.

## Publish

Vercel builds each push to `main`. `vercel.json` runs `npx convex deploy --cmd 'pnpm build'`: it pushes the Convex functions to the production deployment, then builds Next with that deployment's URL. Other branches fail to build because their previews have no deploy key.

1. Create the production deploy key and give it to Vercel without printing it:

   ```sh
   npx convex deployment token create vercel-production --prod | vercel env add CONVEX_DEPLOY_KEY production --sensitive
   ```

2. Add `WORKOS_CLIENT_ID`, `WORKOS_API_KEY`, `WORKOS_COOKIE_PASSWORD`, and `NEXT_PUBLIC_WORKOS_REDIRECT_URI` to Vercel's production env. Use the WorkOS production environment's client id and API key, and `https://<your-domain>/callback`.
3. Set Convex's production env with `npx convex env set --prod`: `WORKOS_CLIENT_ID` (production client id), `INBOUND_EMAIL_SECRET`, and `OWNER_WORKOS_USER_ID`. WorkOS gives you a separate user id in each environment, so the production owner id differs from the local one.
4. In WorkOS production, add the redirect, sign-in, and sign-out URLs on your domain, and enable Google with your own Google Cloud OAuth client.

## Install Gmail Sync

1. Open [Apps Script](https://script.google.com/) in the Google account that receives your bank emails. Create a standalone project named `fud Gmail Sync`.
2. Replace the editor's `Code.gs` contents with `apps-script/Code.js`. The filename in the editor can remain `Code.gs`; the code is plain Apps Script V8 JavaScript.
3. Open **Project Settings** and enable **Show "appsscript.json" manifest file in editor**. Return to the editor, open `appsscript.json`, and paste `apps-script/appsscript.json`. Save. This enables the Gmail advanced service and sets `Asia/Jakarta` and V8. If the editor asks, click **Services → + → Gmail API → Add**, using version `v1` and identifier `Gmail`.
4. In **Project Settings → Script Properties**, add:

   | Property       | Value                                                          |
   | -------------- | -------------------------------------------------------------- |
   | `FUD_ENDPOINT` | Full `https://<deployment>.convex.site/inbound/email` URL      |
   | `FUD_SECRET`   | Same value as Convex's `INBOUND_EMAIL_SECRET`                  |
   | `GMAIL_QUERY`  | Your sender filter, such as `from:(bca.co.id OR bankjago.com)` |

5. Select `syncEmails` in the function menu and click **Run**. The consent screen should ask only to read email, not to send or delete it. It also asks to connect to an external service and manage triggers. Approve these permissions in your account. The first run reads the last 24 hours plus the ten-minute overlap. Check **Executions** for errors and the app's **Bank emails** list for receipts.
6. Select `installTrigger`, click **Run**, then open **Triggers**. Confirm one time-driven trigger for `syncEmails`, at one-minute intervals. Running the installer again replaces that trigger. No web app deployment is needed for this script.

`SYNC_CURSOR` and `FUD_SENT_IDS` are managed by the script; do not seed them for normal setup. The script holds a script lock, follows every Gmail API message page, and processes messages oldest first. It reads headers without regard to case and decodes the first inline plain-text and HTML bodies through nested MIME parts, using each part's charset or UTF-8. It skips attachments.

To backfill, set `SYNC_CURSOR` to `0` for all matching mail, or to a past time in epoch milliseconds. Try a few days first; each run saves progress so later runs resume the backfill.

After each 202, it saves the message id and timestamp in `FUD_SENT_IDS` and advances the cursor without moving it backwards. Later runs search ten minutes before that cursor but skip saved ids, including late messages sent during the overlap. At the end of each run, it drops ids older than the cursor's ten-minute overlap bound to keep the property small; each Script Property value has a 9 KB limit. Convex still deduplicates message ids as a second guard.

Before posting, the script measures the JSON's UTF-8 bytes. Above 250 KiB, it drops HTML, then cuts plain text to fit and logs each change. A 400 or 413 logs the message id and status, records the id as handled, and lets the cursor advance past it. Other non-202 responses stop the run. A network exception releases the lock and retains handled ids and cursor progress. The script sizes date windows with id-only searches, doubles windows that held fewer than 50 ids, and halves windows with more than 100 ids down to Gmail's one-second search limit. Completed windows advance the cursor to their end, including empty windows, and a run starts no new message after 270 seconds.

Google documents `after:` and `before:` bounds in epoch seconds, which avoid PST date interpretation. The script searches each window with both bounds and filters `internalDate` timestamps in milliseconds; the last window ends at the run's start time. The Gmail API matches individual messages, so another message in the same thread must match the sender query itself. [Google Gmail search and filtering](https://developers.google.com/workspace/gmail/api/guides/filtering).

The manifest has three scopes: `gmail.readonly` for `Gmail.Users.Messages.list/get`, `script.external_request` for `UrlFetchApp.fetch`, and `script.scriptapp` for `ScriptApp.getProjectTriggers`, `deleteTrigger`, and `newTrigger`. It requests no Gmail send, modify, or delete access. [Gmail API message reads](https://developers.google.com/workspace/gmail/api/reference/rest/v1/users.messages/get), [ScriptApp triggers](https://developers.google.com/apps-script/reference/script/script-app), [URL Fetch](https://developers.google.com/apps-script/reference/url-fetch/url-fetch-app).

## Post a test Inbound Email

Set `FUD_ENDPOINT` and `FUD_SECRET` in your shell to your endpoint and inbound secret, then run:

```sh
curl -i -X POST "$FUD_ENDPOINT" \
  -H "Authorization: Bearer $FUD_SECRET" \
  -H 'Content-Type: application/json' \
  --data '{"gmailMessageId":"fud-test-email-1","from":"test@example.com","subject":"Test Inbound Email","receivedAt":1790812800000,"text":"A test receipt"}'
```

For the anonymous local backend, use `http://127.0.0.1:3211/inbound/email`. Expect 202 and one `unrecognized` Inbound Email. Repeat the request: expect 202 and still one row. Missing or wrong authorization returns 401. Malformed JSON or fields return 400; bodies over 256 KiB return 413. The receiver validates fields before running the internal mutation.

Reread stored Inbound Emails that are not parsed: `npx convex run --prod inboundEmails:reparse`.

## Cost

The target running cost is **$0/year** on the free plans, within their limits, using the supplied hosting subdomain rather than a paid domain.

| Service            | Plan                               | Relevant included limits                                                                     | Yearly cost |
| ------------------ | ---------------------------------- | -------------------------------------------------------------------------------------------- | ----------- |
| Vercel             | Hobby, personal/non-commercial use | 100 GB Fast Data Transfer/month; 1M function invocations/month; 4 CPU-hours/month            | $0          |
| Convex             | Free                               | 1M function calls/month; 0.5 GB database                                                     | $0          |
| WorkOS             | AuthKit free tier                  | First 1M monthly active users free                                                           | $0          |
| Google Apps Script | Consumer Google account            | Trigger runtime 90 min/day; URL Fetch 20,000/day; Gmail read/write excluding send 20,000/day | $0          |

Sources: [Vercel Hobby](https://vercel.com/docs/plans/hobby), [Convex pricing](https://www.convex.dev/pricing), [WorkOS pricing](https://workos.com/pricing), [Apps Script consumer quotas](https://developers.google.com/apps-script/guides/services/quotas).

The trigger runs every minute to bring new bank emails into view within about a minute; if the 90-minute daily runtime quota bites, change `.everyMinutes(1)` to `.everyMinutes(5)` and run `installTrigger()` again. At 1,440 executions/day, the runtime budget averages 3.75 seconds per execution. Overlap searches count toward Gmail quotas; saved ids avoid repeat message reads and URL Fetch calls. Stored email bodies accumulate toward Convex's database limit.

## Commands

```sh
pnpm dev         # Next and Convex
pnpm build       # Next production build
pnpm typecheck   # App, tests, and Convex
pnpm lint
pnpm test        # BCA fixtures, rereading, Owner gate, and Apps Script VM tests
pnpm test:e2e    # Four HTTP tests against a disposable anonymous local Convex backend
pnpm format
```

`test:e2e` copies the backend into a temporary project, starts `CONVEX_AGENT_MODE=anonymous npx convex dev` on spare local ports, and sets a public test key with `npx convex env set INBOUND_EMAIL_SECRET`. It waits for ready functions, sends real HTTP requests, and reads stored rows with `npx convex data`. Each test uses a unique Gmail message id. Polling file watching avoids `EMFILE`. Teardown stops the backend and removes the temporary project. No login or hosted deployment is needed.

`convex/_generated` is generated by the Convex CLI and kept in the repo. `.env.local`, local backend state, dependencies, and build output are ignored. BCA test fixtures preserve the email markup with fictional personal values. UI behavior on a physical phone, real Google sign-in, the read-only consent screen, advanced-service body representations and charset decoding, Gmail search results, Google-side trigger execution, and hosted free-tier usage need checks in the Owner's accounts.
