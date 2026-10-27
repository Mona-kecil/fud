# Domain terms

**Owner**:
The signed-in person who owns one private fud record, identified by the subject of a verified WorkOS token. The web app uses a session token; MCP uses a Connect user access token with the MCP resource audience. Neither token is accepted at the other's entry point. Each Owner's records, Payees, Gmail connection and Alerts are separate. A request never chooses its Owner through parameters.
_Avoid_: customer, tenant, account holder, member

**Inbound Email**:
A selected Gmail receipt stored with its Gmail message id, mailbox, canonical sender, exact supported subject, received timestamp, and Parse Status. It contains no Email Body. Gmail message ids deduplicate within the Owner and mailbox.
_Avoid_: forwarded message, webhook event, notification record

**Email Body**:
The inline plain text and HTML read in memory for parsing. Fud discards all bodies after parsing, including failed and unrecognized receipts. It never requests separate attachment downloads or loads remote images or links. Slimmed HTML is a Parser helper, not a storage or redaction policy.

**Gmail Sync**:
The Worker process that imports selected receipt sources through Gmail OAuth with `gmail.readonly`. Google grants mailbox-wide permission; the server's search and metadata checks limit Fud's actual reads. The Owner chooses BCA, KlikBCA, Grab or forwarded Apple receipts and 30, 90 or 365 days of initial history. Matching new receipts continue until Disconnect. Cron queues work every five minutes. Each bounded run fixes its time window, saves page progress after receipt commits, and searches ten minutes before the Sync Cursor. Exact sender, subject, received time, spam/trash labels and a 256 KiB message-size limit are checked before bodies. Apple additionally requires the connected address as sender and the SENT label. Completed receipts skip body refetch. Tokens are encrypted and bound to the Owner and connection generation; stale or disconnected jobs cannot write records. Live UI updates are deferred; Refresh reads new results.
_Avoid_: email forwarding, relay, ingestion job

**Sync Cursor**:
The millisecond timestamp through which a complete filtered Gmail import has run, stored in D1 as `syncedThrough` and never moved backwards. A run keeps fixed lower/upper bounds and a Gmail page token. Transient errors retain its unfinished page; retries deduplicate committed receipts. Cron resumes work after a crash or failed enqueue. Backdated mail outside the ten-minute overlap needs an explicit Import now within the selected history. Import now also refetches failed or unrecognized receipts; no stored body exists for offline reparse.
_Avoid_: watermark, offset, checkpoint

**Parser**:
A pure function with an id and sender match that turns an Inbound Email into Transaction fields or a Grab Receipt, or returns null. The registry reads BCA transaction journals, BCA cash emails, KlikBCA debit card purchases and refunds, Grab ride and tip receipts, and Apple receipts and invoices forwarded by the Owner. The Apple Parser accepts any outer sender and checks Apple's sender in Mail's forwarded header. Its timestamp comes from the forwarded Date line with its GMT offset. An unreadable email of a known layout throws a reason for a failed Parse Status.
_Avoid_: extractor, recognizer, adapter

**Parse Status**:
The stored discriminated union: `parsed` with a Transaction id, `grabReceipt` with a Grab Receipt id, `unrecognized`, or `failed` with a reason.
_Avoid_: processing state, outcome, classification

**Transaction**:
A debit or credit derived from an Inbound Email, with an integer amount in hundredths of the currency unit, currency, counterparty, timestamp, Parser id, and an optional reference. Inbound Emails with the same reference share one Transaction. Apple references use `apple:<ORDER ID>`. The Transaction's email id points to the first Inbound Email that created it; each copy's Parse Status points to that Transaction. Inbound Emails without a reference create separate Transactions.
_Avoid_: payment, expense, entry, movement

**Grab Receipt**:
A Grab E-Receipt read from an Inbound Email: booking code, kind (ride or tip), IDR amount in hundredths, and places. A ride's places are its pickup and drop-off names; a tip's are its pickup and destination addresses. A Grab Receipt is not a Transaction: the card charge already counts the money.

**Grab Trip label**:
The month row for `GRAB* <booking code>` shows `From → To`, prefixed with `Tip · ` for tips. Matching amount and currency decide kind, with ride preferred on a tie; otherwise a ride receipt wins, then a tip receipt. Places use the ride's names, or the tip's addresses through the first comma. Credits use the same rule. No receipt keeps the Payee name. The Payee stays Grab.

**Payee**:
A counterparty whose merchant name trims leading and trailing whitespace and collapses whitespace. Names starting with `GRAB*` in any letter case become Grab because each charge has a booking code. Other names keep their spelling. The key uses the merchant name in uppercase. One row in `payees` assigns its Group to every Transaction with that key. No row means Not grouped.

**Group**:
One of the ordered spending groups in `domain/groups.ts`. A Payee has at most one Group. My accounts appears apart from spending.

The catalog includes Subscriptions, Personal care, Entertainment, Gifts & donations, Insurance, and Fees & taxes. Adding a Group changes no stored assignment or saved Owner Preferences. A Group's `repeats` flag controls eligibility for the Repeating Payment heuristic; it does not establish a subscription by itself.

**AI access**:
A remote MCP connection to the Owner's own AI client. WorkOS Connect verifies identity and consent; a Fud grant binds the Owner, client and consent. A new consent starts with read access. Only the signed-in Owner can enable category writes or revoke access in Settings. Every MCP call checks the grant; writes also check its current generation inside the D1 batch. Revocation persists across token refresh. An AI client with write access can apply category batches; per-action confirmation depends on that client's settings. Fud performs no model inference or scheduled categorization. Tools expose parsed financial records without Email Bodies, source email metadata, Gmail credentials, references or Grab addresses.

**Group change batch**:
A bounded set of at most fifty Payee Group changes with before and after values. A null after value clears an assignment. Preparing a batch saves a fifteen-minute proposal without changing categories. Applying it changes all history and future Transactions for the Payees, in one D1 transaction. A global Owner Group version rejects a proposal after any intervening category change, including an unrelated Payee edit. Retrying an applied batch returns its original result without applying it again. Undo creates an inverse batch only while the applied Group version remains current. MCP cannot change My accounts, amounts, Transaction provenance, preferences, Gmail, Alerts or Repeating Payment ends.

**Payee page**:
The record for one Payee at `/payee?name=<Payee key>&month=YYYY-MM`. Month rows, Big Payments, and Repeating Payment names open it. It shows the Group, IDR net Spent, payment count, average IDR debit labeled Average payment, and first and latest Jakarta payment dates. Transactions start with the three newest months that have Transactions. Show earlier payments reveals six more months per press and focuses the first new month heading. Changing the Payee resets the reveal. My accounts labels its IDR net Moved · not counted and its chart Moved each month; other Payees use Spent each month. A Payee with other currencies shows IDR only beside its amounts. Monthly bars span up to twelve months through today, with no month before this Payee's first Transaction. Change opens the Group sheet. Each Transaction month links to its month screen; the back link returns to the month in the URL.

**Group Suggestion**:
A Group fud proposes for a Not grouped Payee. The Owner confirms it; fud never assigns a Group by itself. Grouped Payees with shared words cast one vote each, excluding My accounts and generic, short, or digit-bearing words. A sole winning Group takes precedence. A tie or no votes falls through to merchant keywords; the first matching keyword in the Payee key wins. The Group sheet shows the suggestion above the ordered Group choices.

**Spent**:
IDR debits minus IDR credits, excluding Payees in My accounts. Everyday plus Big Payments equals Spent. Other currencies appear in lists and count toward no total. Calendar months and days use Asia/Jakarta.

**Big Payment**:
An IDR Transaction counted in Spent whose amount meets the Owner's threshold. The default is Rp 800,000 (`amountMinor >= 80_000_000`). Group membership does not decide Big Payments. Debits and credits use the same threshold. A Big Payment credit reduces Big. My accounts and other currencies count toward neither Big nor Everyday. A threshold change recomputes current and historical Big Payments, Everyday, usual amounts, Pace, Trends, Payee rows and Alert evaluation.

**Owner Preferences**:
The Owner's Big Payment threshold and selected Groups, stored under the verified Owner in `ownerPreferences`. A missing record uses the default threshold, all current Groups and `onboarded: false`. Saving a positive safe-integer threshold in minor units and a nonempty set of unique Group ids marks the Owner onboarded. Selected Groups control UI category choices; they never filter stored Transactions, queries, history or totals. Changing preferences sends no Alert.

**Everyday**:
IDR Spent that is not a Big Payment. Its usual amount is the median Everyday through the same day for the six preceding months with Transactions, with at least three such months. On the month's last day, it uses each prior month in full.

**Pace**:
Cumulative Everyday through each shown Jakarta day, beside the usual Everyday amount for every day of the month. The usual amount uses the same counted months and median as Everyday. Its value on the last shown day is the summary's usual amount.

**Trends**:
Everyday and Big Payments for the twelve calendar months ending at the current Jakarta month, with no month before the earliest Transaction. The current month shows Spent through today. Each Group with IDR Spent in the window shows its monthly amounts, excluding My accounts, with Not grouped last. Its usual amount is the median Spent through the same Jakarta day for the six months before the current month that have Transactions, with at least three such months. The day caps at each prior month's length. On the current month's last day, it uses each prior month in full. A counted month without that Group contributes zero. Past-month bars keep full-month Spent. Partial months label the comparison Usual by followed by today's date.

**Groups against usual**:
Each Group's IDR Spent this month through the shown day beside its usual amount, by the Trends rule with the shown month in place of the current one. Groups with no Spent and no usual drop out. The Month screen shows them on one slip in one of two views: Usual lists each Group with a bar and its usual mark; Blocks sizes a block per Group by Spent. The view persists per device in localStorage and the `nota.view` cookie, so the server renders it on first paint.

**Sign**:
A mark on an amount above its usual. Above usual (amber) needs a gap of at least 10% of usual and at least Rp 50,000. Far above (red) needs at least 50% and at least Rp 250,000. Both conditions hold together, so a large share of a small habit stays unmarked, and so does a small share of Rent. A gap within the larger of 3% of usual and Rp 1,000 reads At usual. A usual of zero reads Usually nothing by now and takes no Sign.

**Alert**:
The Far above Alert is one Web Push notification per Jakarta calendar month when the current month's Everyday through today takes the red Sign: at least 50% and Rp 250,000 above its usual. No usual, or a usual of zero or less, takes no Alert. Only a new Transaction inserted by a received Inbound Email checks the current month. Gmail retries, reference copies, reparse, and Group changes send no Alert. Past months never receive Alerts. The month is recorded when the send is scheduled, and only while VAPID settings and at least one subscribed device exist; until then a later new Transaction checks again. Failed delivery does not retry that month. The Owner turns Alerts on or off per device. One browser endpoint belongs to one Owner. Signing out removes that browser's server registration and leaves other devices subscribed. Existing browser permission does not enable Alerts for another Owner. iPhone Web Push requires iOS 16.4 or later and fud installed on the Home Screen.

**Repeating Payment**:
A Payee and currency whose latest debit before the cutoff is at most 45 elapsed days old and matches the amount of the preceding debit, 25 to 38 elapsed days apart, inclusive. Credits do not count. Payees in My accounts, Food & drink, Groceries, Transport, Shopping, Entertainment, and Cash & e-wallets do not count. Not grouped Payees count. The next date is one Jakarta calendar month after the latest debit, capped at that month's last day. Only IDR amounts count toward the monthly total.
Ending stores its Payee key, currency, and latest debit timestamp (`lastPaidAt`). A latest debit at or before an end for that Payee key and currency does not appear. A later debit that forms a new match brings it back. Ending twice keeps one row with the greatest `lastPaidAt`.
