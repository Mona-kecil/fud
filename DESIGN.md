# Design

Fud uses a cheerful consumer interface with a pink piggy-bank mascot, cream surfaces, butter yellow, coral pink, and Plus Jakarta Sans. The Owner chose this direction on 25 October 2026 after reviewing the interactive mascot prototype.

PRODUCT.md describes the product. CONTEXT.md defines its terms. This file records the approved visual direction; it replaces the earlier thermal-receipt direction.

## Mascot

The original approved mascot is [public/mascot.png](public/mascot.png). Use this asset for Fud from now on. Keep its pink body, aubergine outline, yellow coin, coin slot, waving pose, and transparent background. Do not regenerate or replace it during UI work.

The mascot is optional. Use it where it helps: onboarding, an empty state, import feedback, or a prompt to group a Transaction. Omit it from screens that already explain their task. A speech bubble names a concrete next action, such as checking a Transaction that has no Group. Keep the amounts and controls readable beside it.

The app logo is [public/logo.png](public/logo.png): the same pig leans against and hugs the lowercase `fud` wordmark. Use the full logo on entry screens. App headers use the selected v1 pose, [public/mascot-hug-v1.png](public/mascot-hug-v1.png), hugging the left side of a live `fud` wordmark. The Owner chose v1 over the poses resting above the lettering. The original mascot and logo stay unchanged.

Use [public/mascot-welcome-v1.png](public/mascot-welcome-v1.png) beside the onboarding title and [public/mascot-sorting-v1.png](public/mascot-sorting-v1.png) beside the prompt to group Payees. These poses use the original character.

The browser favicon in `app/icon.png` has a transparent background. The home-screen icon in `app/apple-icon.png` keeps the cream background and is also used by the install manifest. Both use the same pig's face. The built-in imagegen tool generated the logo and icon from `public/mascot.png`. Logo prompt: the approved pig hugging the left edge of a readable lowercase `fud` wordmark, brown ink, transparent background, unchanged character. Icon prompt: a square close crop of the approved pig's head and shoulders on cream, unchanged face, ears, coin and illustration style, no text. Favicon edit prompt: remove only the cream background, preserve the exact pig, coin, pose, texture and linework, and output an alpha-transparent PNG.

The mascot was generated with the built-in imagegen tool. Its original generation prompt:

> Use case: illustration-story. Asset type: original mascot for a friendly Indonesian personal spending app called Fud. Create one cute tiny piggy-bank character, full body, on a genuinely transparent background. A compact, slightly pear-shaped pink pig with small rounded ears, two tiny oval eyes, an oval snout, short feet and a visible little coin slot on its head. Warm coral-pink fills, dark aubergine outlines, flat two-dimensional hand-drawn editorial illustration with slightly imperfect confident lines and subtle paper texture within the character. Cheerful calm expression, one little arm raised in a welcoming wave. A small butter-yellow coin balanced above the coin slot. Recognizable at 100 pixels tall. Simple silhouette and generous transparent space, no scene, no background, no typography, no letters, no logos. Avoid 3D renders, plastic gloss, emoji look, kawaii glitter, sparkles, heavy shadows, gradients, uncanny teeth, excessive detail. It should feel like a warm small hand-drawn friend in a real consumer product.

## Palette

| Role          | Colour    | Use                                           |
| ------------- | --------- | --------------------------------------------- |
| Cream         | `#fff9eb` | Main surface                                  |
| Ink           | `#3b2b25` | Text and primary actions                      |
| Secondary ink | `#786558` | Supporting text                               |
| Butter yellow | `#ffda6d` | Active navigation, selected sources, Everyday |
| Coral pink    | `#f8bec4` | Selected Groups, Big Payments                 |
| Rule          | `#ded2bc` | Dividers and control borders                  |
| Action red    | `#a33627` | Text actions and errors                       |

Use space between sections and a border where it separates information. Give the mascot room beside useful copy. Avoid decorative stat cards, illustration-only charts, and tinted icon tiles.

## Type

Use **Plus Jakarta Sans** for headings, body text, controls, amounts, dates, and counts. Load it once through `next/font/google`; the app serves the resulting font files. Do not mix it with Bricolage Grotesque, Schibsted Grotesk, or Martian Mono.

Use tabular figures for amounts that change or line up. Keep amounts uncondensed. Body text uses weight 400; controls and amounts use 500–600; headings use 600–800. Figures remain readable at phone widths.

Amounts use Indonesian rupiah formatting. Keep a full amount where space allows; use the app's compact amount format where needed.

## Product flow

- Onboarding lets the Owner choose supported receipt sources, Groups, and their Big Payment threshold. Rp800,000 is the original Owner's preference, not a rule for everyone.
- Gmail connection explains that Google's permission covers the mailbox, while Fud filters the sources it fetches. Explain body disposal and retained transaction facts before consent.
- The Month screen leads with Spent, separates Everyday and Big Payments, and offers the next action for Transactions that need a Group.
- Use Bahasa Indonesia for the redesigned consumer flow. Write short labels that name the action. The mascot can speak in a conversational voice.
- Show only implemented receipt sources as supported. More banks and e-wallets require fixtures, Parsers, and admission rules before import can be enabled.

## Interaction

Touch targets measure at least 44px. Inputs use a font size of at least 16px. Preserve visible keyboard focus and browser zoom. Gate hover styles by input capability and respect reduced motion.

Existing Month, Trends, Payee, Group, import, and Alert behavior remains defined by the implementation and CONTEXT.md. The visual migration must preserve those behaviors while the new preferences and onboarding are built. The approved prototype demonstrates a direction; its Gmail and notification actions are simulations.
