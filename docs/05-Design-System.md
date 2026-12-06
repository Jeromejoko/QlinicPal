# QlinicPal
## Design system (feature 00.07)
Version 0.1 | Approved direction: **A · Calme clinique** | December 2026

The approved mock-up is the "A · Calme clinique" board on the design canvas. These rules turn it into code.
The tokens live in `src/index.css` (`@theme`). The building blocks live in `src/components/ui/`.

### Principles
- **Calm and clinical:** white surfaces on a soft grey page, one teal accent, no decoration.
- **Readable on cheap screens and in bright light:** body text 15–16px, nothing below 13px, contrast at least 4.5:1.
- **Easy to tap:** every button, link and field is at least 44px tall.
- **Bilingual:** every word comes from a translation key (`src/lib/i18n/`). Layouts must fit French, which runs about 20% longer than English.
- **Built for long lists:** side menu plus tables. Tables scroll sideways on small screens; nothing is cut off.

### Colours
| Token | Hex | Use |
|---|---|---|
| `canvas` | #F6F8F9 | Page background |
| `surface` | #FFFFFF | Cards, menu, tables, inputs |
| `line` / `line-soft` / `line-strong` | #E2E8F0 / #F1F5F9 / #CBD5E1 | Borders, row dividers, input borders |
| `ink` | #0F172A | Main text |
| `muted` | #475569 | Secondary text and labels |
| `brand` / `brand-hover` | #0F766E / #115E59 | Primary buttons, logo, links |
| `brand-soft` | #E6F4F2 | Selected menu item, role chips |
| `success` on `success-soft` | #166534 on #DCFCE7 | "Active" status |
| `danger` on `danger-soft` | #B91C1C on #FEF2F2 | Errors, "Suspended" warnings |

### Type
Inter, self-hosted. There is no call to Google Fonts, which saves bandwidth and avoids a third party.
| Use | Size / weight |
|---|---|
| Page title | 26px / 700 |
| Card figure | 28px / 700 |
| Body, buttons, menu | 15–16px / 400–600 |
| Labels, table headers, chips | 13–14px / 500–600 |

### Shapes and spacing
- **Corners:** cards 12px; buttons and inputs 8px; chips fully rounded.
- **Spacing:** steps of 4px. Page padding is 28–32px. Gaps between sections are 24px.
- **Buttons:**
  - primary: teal fill, white text
  - secondary: white with a grey border
  - danger: white with a red border

  All are at least 44px tall, or 36px for actions inside table rows, with the row providing the larger tap area.

### Layout
- Side menu on the left (220–260px) and content on the right. On a phone, the menu stacks above the content.
- Modules that aren't built yet stay visible in the menu but are greyed out and marked "Coming soon", so staff can see what's planned.
