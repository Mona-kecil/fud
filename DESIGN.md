# Design

fud prints like a shop receipt. The working name for the look is Nota, the Indonesian word for a receipt. Each card is a slip of thermal paper. It sits on a darker counter, and a printer's blade has torn its bottom edge. Numbers print in a condensed mono. One red marks trouble.

PRODUCT.md says who uses fud and why. CONTEXT.md defines every term used here.

## Surfaces

| Token       | Light     | Dark      | Use                                       |
| ----------- | --------- | --------- | ----------------------------------------- |
| `--counter` | `#e6e1d5` | `#131210` | Page behind the slips                     |
| `--paper`   | `#fbf9f3` | `#23211d` | Slips, sheets, tab bar                    |
| `--ink`     | `#1f1c18` | `#ede7da` | Text, primary buttons                     |
| `--ink-2`   | `#5a544a` | `#aaa293` | Secondary text                            |
| `--ink-3`   | `#9a9285` | `#6d675d` | Idle tabs, faint labels                   |
| `--rule`    | `#d8d1c2` | `#3b372f` | Hairlines, dotted leaders                 |
| `--red`     | `#b92a20` | `#ff7b68` | Far above usual, Big Payments, live state |
| `--amber`   | `#a86a00` | `#f0b84a` | Above usual (text)                        |

- **Slip.** Paper with a 3px top radius. The bottom edge is a row of 12px teeth, cut with a conic-gradient mask. Two drop shadows lift it off the counter.
  - A mask clips box-shadow, so the shadow comes from `filter: drop-shadow` on a wrapper.
- **Sheet.** The Group sheet is a slip pulled up from the printer. On a phone the teeth run along its top edge. On a desktop it slides in from the right, with the teeth along its left edge.
- **Dark mode** follows the system. The paper turns warm charcoal, never pure black.

## Group inks

Each Group prints in a muted printer colour (`--g-<group>`). Dark mode lifts each ink toward pastel. Red belongs to no Group, so Food & drink prints in a burnt amber.

A Group's ink appears as a 9px dot beside its name. It also fills the Group's bar in the Usual view and its tile in the Blocks view. My accounts prints in grey and stays out of Spent.

## Type

- **Sans:** Schibsted Grotesk (`--nota-sans`), for words.
- **Mono:** Martian Mono at 87.5% width (`--nota-mono`), for every amount, date, and count. The condensed width mimics a thermal printer. Figures stay tabular, so columns of amounts align.
- Titles use weight 650 with tight tracking. Labels are 11 to 13px, and body text is 15px.
- Amounts print as `Rp 4.218.500`. Narrow places use the compact form (`Rp 4,22 jt`, `Rp 85 rb`).

## Signs

A Group spending past its usual earns a sign. A sign needs both a share and a sum. Twice a Rp 20.000 habit is pocket change, while 120% of Rent is Rp 750.000.

| Sign        | Shape                      | Rule                                                                                                 |
| ----------- | -------------------------- | ---------------------------------------------------------------------------------------------------- |
| Above usual | Amber triangle with a mark | At least 10% and at least Rp 50.000 above                                                            |
| Far above   | Red disc with a mark       | At least 50% and at least Rp 250.000 above                                                           |
| _(no sign)_ |                            | At usual (within 3% or Rp 1.000, whichever is larger), under usual, no usual yet, or a usual of zero |

The sign follows the Group's name in the Usual view. In the Blocks view it sits in the tile's top-right corner. Each sign carries its own accessible label. The key beside the Groups note serves only the eye.

## Groups views

The Groups slip shows the open month in two views. A segmented switch in the slip's header picks between them, and its thumb slides.

- **Usual** (default): one row per Group, sorted by Spent, with Not grouped last. Each row has a bar for this month and a tick where a usual month stood by the same day. Below the bar: "Rp X above usual" and "usual Rp Y".
- **Blocks:** a squarified treemap of Spent, one tile per Group. A tile shows its share and its standing against usual. Tiles too small for a label fall into a list below the map.

The choice persists. It lives in localStorage and in a `nota.view` cookie. The server reads the cookie, so the first paint shows the chosen view. Tapping a row or tile filters the day list to that Group. "Show all" clears the filter.

## Motion

| Token           | Curve                             | Use                      |
| --------------- | --------------------------------- | ------------------------ |
| `--ease-out`    | `cubic-bezier(0.23, 1, 0.32, 1)`  | Entrances, presses, bars |
| `--ease-in-out` | `cubic-bezier(0.77, 0, 0.175, 1)` | On-screen moves          |
| `--ease-drawer` | `cubic-bezier(0.32, 0.72, 0, 1)`  | Payee push               |

- **Press:** `scale(0.97)` over 140ms on every pressable.
- **Hover:** styles sit behind `@media (hover: hover) and (pointer: fine)`.
- **Timing:** bars and ticks grow over 260ms. The month's slips reveal top-down with a clip-path over 240ms. The Payee push takes 340ms.
- **Printing:** a new Transaction prints into its day with a clip-path reveal. A toast names it.
- **Rolling amounts:** changed totals count to their new value.
- **View switch:** the incoming view fades up 4px over 200ms (`@starting-style`).
- **Reduced motion** sets every duration to zero. Nothing animates from `scale(0)`. Keyboard actions never animate.

## Phone

The phone is the main target: an iPhone, one hand, often as an installed web app.

- **Tab bar:** a paper tab bar at the bottom holds Month, Trends, and Emails. A red square badge on Month marks a Transaction not yet seen.
- **Month:** the slips stack in this order.
  - Month bar
  - The answer ("Rp X above a usual month by 13 Oct")
  - Total
  - Pace
  - Groups
  - Decisions (Group Suggestions, Repeating Payments)
  - Big Payments
  - Days
- **Month swipe:** swiping the top slips sideways changes the month. A swipe counts past 80px or 500px/s.
- **Payee push:** opening a Payee pushes its page in from the right. The page beneath shifts 24% left and dims. Back, or a swipe to the right, returns.
- **Group sheet:** a bottom drawer (vaul) with the suggestion first, then every Group.
- **Toasts:** they sit above the tab bar.

## Desktop

At 900px and wider, the layout splits into three columns, up to 1440px wide in all.

- **Rail (228px):** the wordmark, the three places, and a foot note.
- **Column (up to 600px):** the screen's slips.
- **Panel (at least 360px):** a Payee opens here instead of pushing. Without a panel, the column widens to 760px.
- The Group sheet slides in from the right, 400px wide.

## Trends

- **Lead:** one sentence names the Group furthest from its usual.
- **Spent each month:** twelve stacked bars. Everyday fills the bottom, and Big Payments hatch the top. A dashed line marks the usual month. The current month's bar prints lighter, since the month is unfinished. Tapping a bar shows its split and an "Open" chip.
- **Groups against usual:** the same rows as the Usual view, sorted by gap. Tapping a row opens the month filtered to that Group.

## Pace

Pace draws Everyday day by day against the usual line through the same day. Where Everyday runs above usual, the area fills red. Where it stays under, the area takes a pale wash. Dragging across the chart scrubs one day, and the readout follows. A mouse scrubs on hover.

## Rules for new UI

- A Group's colour is its ink. Use red and amber only for signs, Big Payments, and live state.
- Every amount uses the mono face with tabular figures.
- Touch targets measure at least 44px.
- Write copy in the CONTEXT.md terms: short, concrete, and without exclamation marks.
