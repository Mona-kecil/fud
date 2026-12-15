# Domain terms

**Owner**:
The signed-in person who owns one private fud record, identified by the subject of a verified WorkOS token. The web app uses a session token; MCP uses a Connect user access token with the MCP resource audience. Neither token is accepted at the other's entry point. Each Owner's records, Payees, Gmail connection and Alerts are separate. A request never chooses its Owner through parameters.
_Avoid_: customer, tenant, account holder, member

**Inbound Email**:
A selected Gmail receipt stored with its Gmail message id, mailbox, canonical sender, exact supported subject or a fixed label for general receipts, received timestamp, and Parse Status. It contains no Email Body. Gmail message ids deduplicate within the Owner and mailbox.
_Avoid_: forwarded message, webhook event, notification record

**Email Body**:
The inline plain text and HTML read in memory for parsing. Fud discards all bodies after parsing, including failed and unrecognized receipts. It never requests separate attachment downloads or loads remote images or links. Slimmed HTML is a Parser helper, not a storage or redaction policy.

**Gmail Sync**:
The Worker process that imports selected receipt sources through Gmail OAuth with `gmail.readonly`. Google grants mailbox-wide permission; the server's search and metadata checks limit Fud's actual reads. New grants cover BCA, KlikBCA, Grab, forwarded Apple receipts and general receipts for a 30-day initial window. A general receipt requires a supported Indonesian or English transaction subject and an aligned sending domain in Gmail authentication results. The Worker rechecks sender, subject, size and timestamp after retrieval. Unparsed general candidates leave no Inbound Email. An optional model attempt leaves an expiring hash and timestamp. Existing grants retain their sources and window. Matching new receipts continue until Disconnect. Cron queues work every five minutes. Each bounded run fixes its time window, saves page progress after receipt commits, and searches ten minutes before the Sync Cursor. Exact sender, subject, received time, spam/trash labels and a 256 KiB message-size limit are checked before bodies. Apple additionally requires the connected address as sender and the SENT label. Completed receipts skip body refetch. Tokens are encrypted and bound to the Owner and connection generation; stale or disconnected jobs cannot write records. Home shows parse failures received today in Jakarta. Settings counts failures in the latest 50 receipts within the active Gmail consent. Unrecognized notices stay out of both counts. The visible app checks import progress on a bounded schedule, refreshes after import and otherwise checks every five minutes. It pauses while hidden, checks stale data on return and rolls the day over at Jakarta midnight.
_Avoid_: email forwarding, relay, ingestion job

**Sync Cursor**:
The millisecond timestamp through which a complete filtered Gmail import has run, stored in D1 as `syncedThrough` and never moved backwards. A run keeps fixed lower/upper bounds and a Gmail page token. Transient errors retain its unfinished page; retries deduplicate committed receipts. Cron resumes work after a crash or failed enqueue. Backdated mail outside the ten-minute overlap needs a retry within the consented history. A retry also refetches failed or unrecognized receipts; no stored body exists for offline reparse.
_Avoid_: watermark, offset, checkpoint

**Parser**:
A pure function with an id and sender match that turns an Inbound Email into Transaction fields or a Grab Receipt, or returns null. The general Parser checks completed payments, refunds and incoming transfers using labeled fields and payment sentences. It uses explicit transaction dates where available, falling back to the Gmail receipt time. It stores a reference scoped by sending address and transaction kind when a receipt gives an ID. The registry also reads BCA transaction journals, BCA cash emails, KlikBCA debit card purchases and refunds, Grab ride and tip receipts, and Apple receipts and invoices forwarded by the Owner. The Apple Parser accepts any outer sender and checks Apple's sender in Mail's forwarded header. Its timestamp comes from the forwarded Date line with its GMT offset. An unreadable email of a known layout throws a reason for a failed Parse Status.
_Avoid_: extractor, recognizer, adapter

**Receipt layout**:
An ordered set of allowed labels and field positions derived from a general receipt after the local Parser abstains. With separate consent, DeepSeek through Sumopod can select a transaction kind, amount position and counterparty position. Only Fud resolves the private values. Two distinct committed Transactions with matching selections allow local reuse within the same Owner, consent, sender and layout. The cache expires after 30 days and clears on revocation or reconnect.

**Parse Status**:
The stored discriminated union: `parsed` with a Transaction id, `grabReceipt` with a Grab Receipt id, `unrecognized`, or `failed` with a reason.
_Avoid_: processing state, outcome, classification

**Transaction**:
A debit or credit derived from an Inbound Email or a committed Ingestion Source, with an integer amount in hundredths of the currency unit, currency, counterparty, timestamp, Parser id, and an optional reference. Each Transaction points to either one Inbound Email (`emailId`) or one Ingestion Source (`sourceId`), never both. Inbound Emails with the same reference share one Transaction. Apple references use `apple:<ORDER ID>`. The Transaction's email id points to the first Inbound Email that created it; each copy's Parse Status points to that Transaction. Inbound Emails without a reference create separate Transactions.
_Avoid_: payment, expense, entry, movement

**Ingestion Source**:
A non-Gmail Transaction proposal (`voice`, `receipt_image`, `import`, or `manual`) stored under the Owner with status `draft`, `committed`, or `rejected`. Binary voice notes, receipt photos, and scanned PDFs upload over HTTP (`/ingest/media` for web Owners, `/mcp/media` for MCP write grants), extract fields through `gemini-3.5-flash-lite`, and stage a 24-hour draft. Committing a draft writes one Transaction in an atomic D1 batch, updates daily spending projections through triggers, warns on same-day same-amount soft duplicates unless confirmed, and returns the existing Transaction id on retry.
_Avoid_: pending entry, upload record, staging row

**Grab Receipt**:
A Grab E-Receipt read from an Inbound Email: booking code, kind (ride or tip), IDR amount in hundredths, and places. A ride's places are its pickup and drop-off names; a tip's are its pickup and destination addresses. A Grab Receipt is not a Transaction: the card charge already counts the money.

**Grab Trip label**:
The month row for `GRAB* <booking code>` shows `From → To`, prefixed with `Tip · ` for tips. Matching amount and currency decide kind, with ride preferred on a tie; otherwise a ride receipt wins, then a tip receipt. Places use the ride's names, or the tip's addresses through the first comma. Credits use the same rule. No receipt keeps the Payee name. The Payee stays Grab.

**Payee**:
A counterparty whose merchant name trims leading and trailing whitespace and collapses whitespace. Names starting with `GRAB*` in any letter case become Grab because each charge has a booking code. Other names keep their spelling. The key uses the merchant name in uppercase. One row in `payees` assigns its Group to every Transaction with that key. With no row, a confident Group Suggestion supplies a display category. Otherwise the Payee stays Not grouped.

**Transfer check**:
New BCA interbank and QRIS transfers with an explicit beneficiary and general receipts identifying an outgoing transfer carry a flag. Fud asks about the most recent unassigned IDR debit in the current month at or above the Owner’s Alert amount that has this flag and no automatic Group. The Owner can mark the Payee as My accounts or People. Until then, the transfer counts toward Spent. An Alert requires that spending still crosses both limits without those unresolved transfers. The reported total includes them. Fud stores no additional bank details and leaves earlier imports as they are.

**Group**:
One of the ordered spending groups in `domain/groups.ts`. A Payee has at most one Group. My accounts appears apart from spending.

The catalog includes Subscriptions, Personal care, Entertainment, Gifts & donations, Insurance, and Fees & taxes. Adding a Group changes no stored assignment or saved Owner Preferences. A Group's `repeats` flag controls eligibility for the Repeating Payment heuristic; it does not establish a subscription by itself.

**AI access**:
A remote MCP connection to the Owner's own AI client. WorkOS Connect verifies identity and consent; a Fud grant binds the Owner, client and consent. A new consent starts with read access unless the verified OAuth token carries the `fud:write` scope, in which case initial access starts as write. Only the signed-in Owner can change category writes, enable spending rule changes or revoke an existing grant in Settings, and Settings always takes precedence across token refresh. Every MCP call checks the grant; writes also check its current generation inside the D1 batch. An AI client with write access can stage and commit Ingestion Sources and apply category batches; per-action confirmation depends on that client's settings. Deterministic Group Suggestion runs first; `@cf/cloudflare/clef-flash` on Workers AI serves as an optional confidence-gated fallback excluding My accounts. MCP does not require the built-in agent. Tools expose parsed financial records without Email Bodies, source email metadata, Gmail credentials, references or Grab addresses.

**Tanya Fud**:
The browser filters the loaded month by a plain, case-insensitive match on the Payee or transaction name, and answers a short list of example questions locally. An optional pilot lets one verified Owner ask DeepSeek through Sumopod after turning on **Ask access** in Settings. Enter sends the question. The agent reads the Owner's record only through `query`, a semantic layer over Transactions with fixed measures, dimensions and filters, and `calc`, which evaluates arithmetic. Every statement binds the verified Owner. Spent, categories and Jakarta days follow the same rules as the app, and the current month stops today. The model's prose appears with the tool results it used. It cannot see email content, use an MCP grant or change anything except one Payee's category through `set_category`, at most five per question.
_Avoid_: chatbot, assistant

**Ask access**:
The Owner's permission for Tanya Fud to send a question and its query results (Payee names, categories, dates and amounts) to DeepSeek through Sumopod. It is off until the Owner turns it on. **Supervised** returns a category change as a proposal that the Owner approves in the app. **Full access** saves it at once through the Correction path and offers Undo. The Owner can switch between modes or turn it off at any time. It is separate from AI access for MCP clients.
_Avoid_: consent, chat permission

**Group change batch**:
A bounded set of at most fifty Payee Group changes with before and after values. A null after value clears an assignment. Preparing a batch saves a fifteen-minute proposal without changing categories. Applying it changes all history and future Transactions for the Payees, in one D1 transaction. A global Owner Group version rejects a proposal after any intervening category change, including an unrelated Payee edit. Retrying an applied batch returns its original result without applying it again. Undo checks for later edits to the same Payees, then prepares an inverse batch against the current version. Even a change back blocks Undo for an affected Payee. MCP cannot change My accounts, amounts, Transaction provenance, Group preferences, Gmail, notification subscriptions or Repeating Payment ends.

**Payee page**:
The record for one Payee at `/payee?name=<Payee key>&month=YYYY-MM`. Transaction rows and Repeating Payment names open it in a panel. It shows IDR net Spent, payment count, average IDR debit labeled Average payment, and first and latest Jakarta payment dates. Transactions start with the three newest months that have Transactions. Show earlier payments reveals six more months per press and focuses the first new month heading. Changing the Payee resets the reveal. My accounts labels its IDR net Moved · not counted and its chart Moved each month; other Payees use Spent each month. A Payee with other currencies shows IDR only beside its amounts. Monthly bars span up to twelve months through today, with no month before this Payee's first Transaction. Koreksi catatan previews a short correction and asks for confirmation before changing all past and future Transactions with this Payee. Each month links to Transaksi. Closing the panel returns to the previous screen.

**Group Suggestion**:
A possible Group for a Payee without a saved assignment. Only new Owner-confirmed assignments can teach shared-word rules. Saved assignments always control their own Payee. For unresolved purchases, the Owner can share a business name with JeV through Sumopod or opt into automatic recognition of public brands. JeV only identifies business types. Fud applies the category mapping and confirmed preferences locally. When deterministic matching returns null and Workers AI is bound, `@cf/cloudflare/clef-flash` may propose a spending Group above its confidence threshold, excluding My accounts. An automatic match never creates a saved Group.

**Export Report**:
A deterministic `Asia/Jakarta` spending summary over a `weekly` (7-day), `biweekly` (14-day), or `monthly` window, rendered as WhatsApp text, UTF-8 BOM CSV with formula neutralization, structured JSON, or a 1080×1350 SVG summary card. IDR Spent excludes My accounts and incoming money, evaluates monthly pace against the Owner's Spending rules, and keeps other currencies separate. Available at `/export` for web Owners and via the `export_report` MCP tool.

**Spent**:
IDR debits minus IDR credits, excluding Payees in My accounts and receipts flagged as incoming money. An incoming transfer or BCA cash deposit remains visible in history and never counts as a refund. Other currencies appear in lists and count toward no total. Calendar months and days use Asia/Jakarta.

**Owner Preferences**:
The verified Owner's Groups in `ownerPreferences`. A missing record uses the full catalog and `onboarded: false`. Setup keeps existing choices without a category picker. Saved lists do not restrict suggestions, history or totals. Classification uses the catalog except My accounts. Known transfer recipients stay out of merchant classification.

**Spending rules**:
Each Owner has a revision and six limits for usual, above and far above. Percent values are whole percentages of the usual amount. Amount limits are whole rupiah. For each unit, the usual tolerance is below the above limit and the far limit is at least the above limit. The app, mascot, Tanya Fud and Alert evaluation share these limits. A separate per-connection MCP permission allows an agent to replace or reset them. A write checks both the latest revision and the live grant generation. Percentages cap at 200. D1 retains each revision with its timestamp, action and source consent. The Owner can inspect the last 50 changes, undo the latest change or restore defaults in Settings after disconnecting. Changing rules sends no Alert and never subscribes a device.

**Pace**:
Cumulative Spent through each shown Jakarta day. For each day, compare against median cumulative Spent through that day in the preceding six calendar months. Count months with Transactions and require at least three. Cap the day at each prior month's length. On the last day, compare whole months. The dashboard uses `spentPace` and `usualSpentMinor`.

**Trends**:
Spent for the twelve calendar months ending at the current Jakarta month, with no month before the earliest Transaction. The current month shows Spent through today. Each Group with IDR Spent in the window shows its monthly amounts, excluding My accounts, with Not grouped last. Its usual amount is the median Spent through the same Jakarta day for the six months before the current month that have Transactions, with at least three such months. The day caps at each prior month's length. On the current month's last day, it uses each prior month in full. A counted month without that Group contributes zero. Past-month bars keep full-month Spent. Partial months label the comparison Usual by followed by today's date.

**Groups against usual**:
Each Group's IDR Spent this month through the shown day beside its usual amount, by the Trends rule with the shown month in place of the current one. Groups with no Spent and no usual drop out. The API retains these figures for comparisons. The month summary shows the five largest Payees by net Spent.

**Sign**:
A mark on an amount above its usual. By default, Above usual (amber) needs a gap of at least 10% of usual and at least Rp 50,000. Far above (red) needs at least 50% and at least Rp 250,000. Both conditions hold together, so a large share of a small habit stays unmarked, and so does a small share of Rent. A gap within the larger of 3% of usual and Rp 1,000 reads At usual. A usual of zero reads Usually nothing by now and takes no Sign.

**Alert**:
The Far above Alert is one Web Push notification per Jakarta calendar month when the current month's Spent through today reaches the Owner's Far above limits. No usual, or a usual of zero or less, takes no Alert. Only a new Transaction inserted by a received Inbound Email checks the current month. Gmail retries, reference copies, reparse, and Group changes send no Alert. Past months never receive Alerts. The month is recorded when the send is scheduled, and only while VAPID settings and at least one subscribed device exist; until then a later new Transaction checks again. Failed delivery does not retry that month. The Owner turns Alerts on or off per device. One browser endpoint belongs to one Owner. Signing out removes that browser's server registration and leaves other devices subscribed. Existing browser permission does not enable Alerts for another Owner. iPhone Web Push requires iOS 16.4 or later and fud installed on the Home Screen.

**Repeating Payment**:
A Payee and currency whose latest debit before the cutoff is at most 45 elapsed days old and matches the amount of the preceding debit, 25 to 38 elapsed days apart, inclusive. Credits do not count. Payees in My accounts, Food & drink, Groceries, Transport, Shopping, Entertainment, and Cash & e-wallets do not count. Not grouped Payees count. The next date is one Jakarta calendar month after the latest debit, capped at that month's last day. Only IDR amounts count toward the monthly total.
Ending stores its Payee key, currency, and latest debit timestamp (`lastPaidAt`). A latest debit at or before an end for that Payee key and currency does not appear. A later debit that forms a new match brings it back. Ending twice keeps one row with the greatest `lastPaidAt`.
