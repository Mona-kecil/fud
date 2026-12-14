# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

One Owner in Jakarta reads their own BCA spending. They open fud on an iPhone running iOS 26 or later, often as an installed web app. They open Fud to check spending after paying or to see how the month is going. Desktop gives them space to compare Trends and review individual Payees.

## Product Purpose

fud reads bank notification emails and turns them into a month of spending without manual entry. The Owner sees today’s spending and the latest payments at a glance. One tap opens the monthly comparison.

## Positioning

fud needs no bank login, no app from the bank, and no typing. Gmail Sync reads transaction emails across senders and keeps dedicated readers for BCA, KlikBCA, Grab and Apple. Incoming money appears in history without lowering spending. Each figure follows a rule written in CONTEXT.md: Spent, Pace, usual amounts, Repeating Payments.

## Operating Context

- Phone first, one hand, short sessions. Desktop for review.
- Gmail Sync imports receipts into D1. The pilot Owner can allow DeepSeek to interpret masked layouts for unfamiliar general receipts and revoke access under Gmail settings. Fud checks every five minutes while visible, at Jakarta midnight and on return when stale.
- Money is IDR. Some Transactions use other currencies and count toward no total.
- Calendar days and months follow Asia/Jakarta.

## Capabilities and Constraints

- Home shows today’s Spent, a link to the month total, a question field and a timeline. Riwayat lengkap opens searchable history. The month summary groups Pace, the top Payees, Repeating Payments and Trends.
- Typing in Tanya Fud filters transactions by name, and the examples answer locally. With the Owner's permission, Enter asks DeepSeek, which queries the record through tools and shows the results it used. It can propose a category change for the Owner to approve, or save one when the Owner chose Full access. The Owner can authorize an MCP client to adjust comparison and Alert thresholds independently of category access. The Owner manages email, notifications, theme and AI access in Pengaturan.
- Domain terms and default rules come from CONTEXT.md. Query shapes may change to serve the interface.
- One Owner. Every public query and mutation passes the Owner gate.
- Copy is in Bahasa Indonesia. Amounts print as `Rp 4.218.500` (id-ID grouping, no decimals for IDR).

## Brand Commitments

- Name: fud (Financial Buddy), lowercase.
- Prior look (Arial, green accent, flat panels) is rejected as generic. No carry-over.

## Evidence on Hand

- The API scopes D1 reads and writes to the verified Owner. Demos and fixtures use fictional Payees and amounts; never show real personal values.

## Product Principles

1. Lead with one answer. Each screen has a clear first read, then detail on demand.
2. Navigation feels like an app, not linked web pages.
3. Motion tells state: what changed, where it went, what responded.
4. Show the rule behind a number on request; never make the Owner guess what a figure counts.
5. Handle receipt matching and Group suggestions in the background. Respect saved corrections and ask for permission before granting access.

## Accessibility & Inclusion

- Touch targets at least 44px. Honor reduced motion and dark mode. Amounts use tabular figures.
