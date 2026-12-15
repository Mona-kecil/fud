# Design

Fud uses a cheerful consumer interface with a pink piggy-bank mascot, cream surfaces, butter yellow, coral pink, and Plus Jakarta Sans. The Owner chose this direction on 25 October 2026 after reviewing the interactive mascot prototype.

PRODUCT.md describes the product. CONTEXT.md defines its terms. This file records the approved visual direction; it replaces the earlier thermal-receipt direction.

## Mascot

The original approved mascot is [public/mascot.png](public/mascot.png). Use this asset for Fud from now on. Keep its pink body, aubergine outline, yellow coin, coin slot, waving pose, and transparent background. Do not regenerate or replace it during UI work.

Keep the mascot beside the spending amount. Use the sun and moon to reflect the active theme. Keep the amounts and controls readable at every width.

Use [public/logo.png](public/logo.png) on entry screens. In the app, the lowercase `fud` wordmark links home.

Center one spending timeline at up to 896 pixels. Place the date and daily total beside the illustration. The month total opens a summary. Keep the question field above the latest three days with activity. Use the same reading order on the phone.

The daily pig uses transparent crops from the approved poses. It rests on quiet days, waves without a comparison, hums at the usual pace, checks an increase with a magnifying glass and carries a receipt for new Transactions. Keep the motion brief and honor reduced motion.

Use [public/mascot-welcome-v1.png](public/mascot-welcome-v1.png) beside the onboarding title.

The browser favicon in `app/icon.png` has a transparent background. The home-screen icon in `app/apple-icon.png` keeps the cream background and is also used by the install manifest. Both use the same pig's face. The built-in imagegen tool generated the logo and icon from `public/mascot.png`. Logo prompt: the approved pig hugging the left edge of a readable lowercase `fud` wordmark, brown ink, transparent background, unchanged character. Icon prompt: a square close crop of the approved pig's head and shoulders on cream, unchanged face, ears, coin and illustration style, no text. Favicon edit prompt: remove only the cream background, preserve the exact pig, coin, pose, texture and linework, and output an alpha-transparent PNG.

The mascot was generated with the built-in imagegen tool. Its original generation prompt:

> Use case: illustration-story. Asset type: original mascot for a friendly Indonesian personal spending app called Fud. Create one cute tiny piggy-bank character, full body, on a genuinely transparent background. A compact, slightly pear-shaped pink pig with small rounded ears, two tiny oval eyes, an oval snout, short feet and a visible little coin slot on its head. Warm coral-pink fills, dark aubergine outlines, flat two-dimensional hand-drawn editorial illustration with slightly imperfect confident lines and subtle paper texture within the character. Cheerful calm expression, one little arm raised in a welcoming wave. A small butter-yellow coin balanced above the coin slot. Recognizable at 100 pixels tall. Simple silhouette and generous transparent space, no scene, no background, no typography, no letters, no logos. Avoid 3D renders, plastic gloss, emoji look, kawaii glitter, sparkles, heavy shadows, gradients, uncanny teeth, excessive detail. It should feel like a warm small hand-drawn friend in a real consumer product.

## Palette

Follow the device theme by default. **Pengaturan → Tema** offers Sistem, Terang and Gelap. Apply a saved choice before first paint. Use the paired colors in `app/globals.css` for surfaces, controls, text and charts. The light palette below pairs with warm brown surfaces and cream text in dark mode.

| Role          | Colour    | Use                             |
| ------------- | --------- | ------------------------------- |
| Cream         | `#fff9eb` | Main surface                    |
| Ink           | `#3b2b25` | Text and primary actions        |
| Secondary ink | `#786558` | Supporting text                 |
| Butter yellow | `#ffda6d` | Search action and chart accents |
| Coral pink    | `#f8bec4` | Mascot and accents              |
| Rule          | `#ded2bc` | Dividers and control borders    |
| Action red    | `#a33627` | Text actions and errors         |

Use space between sections and a border where it separates information. Give the mascot room beside useful copy. Avoid decorative stat cards, illustration-only charts, and tinted icon tiles.

## Type

Use **Plus Jakarta Sans** for headings, body text, controls, amounts, dates, and counts. Load the variable font locally through `@fontsource-variable/plus-jakarta-sans`. Do not mix it with Bricolage Grotesque, Schibsted Grotesk, or Martian Mono.

Use tabular figures for amounts that change or line up. Keep amounts uncondensed. Body text uses weight 400; controls and amounts use 500–600; headings use 600–800. Figures remain readable at phone widths.

Amounts use Indonesian rupiah formatting. Keep a full amount where space allows; use the app's compact amount format where needed.

## Product flow

- Onboarding offers one Gmail consent flow and a skip action.
- Gmail connection explains that Google's permission covers the mailbox, while Fud filters the sources it fetches. Explain body disposal and retained transaction facts before consent.
- Keep corrections in the Payee panel. Show the effects before asking the Owner to save.
- Use Bahasa Indonesia for the redesigned consumer flow. Write short labels that name the action. The mascot can speak in a conversational voice.
- Show the broad transaction search at consent. Existing connections require a new grant before search expands. Keep the list of specialized readers and examples inside the privacy details.

## Interaction

Touch targets measure at least 44px. Inputs use a font size of at least 16px. Preserve visible keyboard focus and browser zoom. Gate hover styles by input capability and respect reduced motion.
