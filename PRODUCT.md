# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Users

One Owner in Jakarta reads their own BCA spending. They open fud on an iPhone running iOS 26 or later, often as an installed web app. Three situations bring them in: a check right after paying, a daily glance at the month's pace, and a weekly or monthly sit-down with Trends and Payees to group new merchants and end Repeating Payments. Desktop gets its own layout for the sit-down.

## Product Purpose

fud reads bank notification emails and turns them into a month of spending without manual entry. Success: the Owner knows within seconds whether this month runs above or below normal, and in a few taps knows where the money went.

## Positioning

fud needs no bank login, no app from the bank, and no typing. Gmail Sync reads BCA, KlikBCA, Grab, and Apple emails the Owner already gets. Each figure follows a rule written in CONTEXT.md: Spent, Everyday, Big Payment, Pace, usual amounts, Repeating Payments.

## Operating Context

- Phone first, one hand, short sessions. Desktop for review.
- Data arrives live through Convex. A new payment appears without a reload.
- Money is IDR. Some Transactions use other currencies and count toward no total.
- Calendar days and months follow Asia/Jakarta.

## Capabilities and Constraints

- Screens: Month (Spent, Everyday and Big split, Pace, Groups, Repeating Payments, Big Payments, Transactions by day), Trends (twelve months, per-Group usual), Payee page, Group sheet with Group Suggestion, bank email log, sign-in.
- Domain terms and rules come from CONTEXT.md and stay fixed. Query shapes may change to serve the interface.
- One Owner. Every public query and mutation passes the Owner gate.
- Copy is English. Amounts print as `Rp 4.218.500` (id-ID grouping, no decimals for IDR).

## Brand Commitments

- Name: fud (Financial Buddy), lowercase.
- Prior look (Arial, green accent, flat panels) is rejected as generic. No carry-over.

## Evidence on Hand

- Real Owner data lives only in Convex. Demos and fixtures use fictional Payees and amounts; never show real personal values.

## Product Principles

1. Lead with one answer. Each screen has a clear first read, then detail on demand.
2. Navigation feels like an app, not linked web pages.
3. Motion tells state: what changed, where it went, what responded.
4. Show the rule behind a number on request; never make the Owner guess what a figure counts.
5. fud proposes, the Owner decides. No silent Group assignment.

## Accessibility & Inclusion

- Touch targets at least 44px. Honor reduced motion and dark mode. Amounts use tabular figures.
