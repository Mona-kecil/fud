# Domain terms

**Owner**:
The one person allowed to read fud data, identified by the WorkOS user id in Convex's `OWNER_WORKOS_USER_ID` env value.
_Avoid_: customer, tenant, account holder, member

**Inbound Email**:
A Gmail message stored by fud with its Gmail message id, sender, subject, received timestamp, and Parse Status. Its Email Body lives in a separate table.
_Avoid_: forwarded message, webhook event, notification record

**Email Body**:
The optional plain text and slimmed HTML for one Inbound Email, stored once in `emailBodies` and read by parsing. Plain text stays unchanged. Slimmed HTML keeps tags and text, strips attributes, comments, head, style, script, and images, and collapses whitespace.

**Gmail Sync**:
The Apps Script process that reads the Owner's Gmail through the advanced Gmail service with `gmail.readonly` and posts Inbound Emails to Convex. Its `GMAIL_QUERY` Script Property admits Apple receipts and invoices forwarded from Mail only when the Owner sent them, through `from:me`. It searches ten minutes before the Sync Cursor, skips ids in the `FUD_SENT_IDS` Script Property, and prunes ids older than the overlap bound. It trims bodies to 250 KiB and records 400/413 rejections as handled so they do not block later emails.
_Avoid_: email forwarding, relay, ingestion job

**Sync Cursor**:
The millisecond timestamp reached by Gmail Sync after a 202 response or a permanent 400/413 rejection, kept in the `SYNC_CURSOR` Script Property and never moved backwards. Messages run oldest first; another non-202 response or a fetch exception stops progress for a later retry.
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
One of the ordered spending groups in `convex/groups.ts`. A Payee has at most one Group. My accounts appears apart from spending.

**Payee page**:
The record for one Payee at `/payee?name=<Payee key>&month=YYYY-MM`. Month rows, Big Payments, and Repeating Payment names open it. It shows the Group, IDR net Spent, payment count, average IDR debit labeled Average payment, and first and latest Jakarta payment dates. Transactions start with the three newest months that have Transactions. Show earlier payments reveals six more months per press and focuses the first new month heading. Changing the Payee resets the reveal. My accounts labels its IDR net Moved · not counted and its chart Moved each month; other Payees use Spent each month. A Payee with other currencies shows IDR only beside its amounts. Monthly bars span up to twelve months through today, with no month before this Payee's first Transaction. Change opens the Group sheet. Each Transaction month links to its month screen; the back link returns to the month in the URL.

**Group Suggestion**:
A Group fud proposes for a Not grouped Payee. The Owner confirms it; fud never assigns a Group by itself. Grouped Payees with shared words cast one vote each, excluding My accounts and generic, short, or digit-bearing words. A sole winning Group takes precedence. A tie or no votes falls through to merchant keywords; the first matching keyword in the Payee key wins. The Group sheet shows the suggestion above the ordered Group choices.

**Spent**:
IDR debits minus IDR credits, excluding Payees in My accounts. Everyday plus Big Payments equals Spent. Other currencies appear in lists and count toward no total. Calendar months and days use Asia/Jakarta.

**Big Payment**:
An IDR Transaction counted in Spent whose Payee's Group is Rent, Education, or Travel, or whose amount is Rp 800,000 or more (`amountMinor >= 80_000_000`). Debits and credits use the same rule. A Big Payment credit reduces Big. My accounts and other currencies count toward neither Big nor Everyday.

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
The Far above Alert is one Web Push notification per Jakarta calendar month when the current month's Everyday through today takes the red Sign: at least 50% and Rp 250,000 above its usual. No usual, or a usual of zero or less, takes no Alert. Only a new Transaction inserted by a received Inbound Email checks the current month. Gmail retries, reference copies, reparse, and Group changes send no Alert. Past months never receive Alerts. The month is recorded when the send is scheduled, and only while VAPID settings and at least one subscribed device exist; until then a later new Transaction checks again. Failed delivery does not retry that month. The Owner turns Alerts on or off per device. iPhone Web Push requires iOS 16.4 or later and fud installed on the Home Screen.

**Repeating Payment**:
A Payee and currency whose latest debit before the cutoff is at most 45 elapsed days old and matches the amount of the preceding debit, 25 to 38 elapsed days apart, inclusive. Credits do not count. Payees in My accounts, Food & drink, Groceries, Transport, Shopping, and Cash & e-wallets do not count. Not grouped Payees count. The next date is one Jakarta calendar month after the latest debit, capped at that month's last day. Only IDR amounts count toward the monthly total.
Ending stores its Payee key, currency, and latest debit timestamp (`lastPaidAt`). A latest debit at or before an end for that Payee key and currency does not appear. A later debit that forms a new match brings it back. Ending twice keeps one row with the greatest `lastPaidAt`.
