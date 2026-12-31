# QlinicPal
## Design system (feature 00.07)
Version 0.2 | Approved direction: **B · Clear navy** (ADR 0005, replaces A · Calme clinique) | December 2026

The approved look is the product owner's clickable prototype (`Jeromejoko/qlinicpal-health-os`). Only its look,
layout and wording are used, never its code or sample data. These rules turn it into code.
The tokens live in `src/index.css` (`@theme`). The building blocks live in `src/components/ui/`.

### Principles
- **Clear and confident:** white cards with a navy outline on a near-white page, one navy-blue colour for actions, a bright blue edge for emphasis, no decoration.
- **Readable on cheap screens and in bright light:** body text 15–16px, nothing below 13px, contrast at least 4.5:1.
- **Easy to tap:** every button, link and field is at least 44px tall.
- **Bilingual:** every word comes from a translation key (`src/lib/i18n/`). Layouts must fit French, which runs about 20% longer than English.
- **Built for long lists:** side menu plus tables. Tables scroll sideways on small screens; nothing is cut off.

### Colours
| Token | Hex | Use |
|---|---|---|
| `canvas` | #FBFDFE | Page background |
| `menu` | #F4F7FA | Side menu |
| `menu-selected` | #E1E8F1 | Selected menu item |
| `surface` | #FFFFFF | Cards, tables, inputs |
| `line` / `line-soft` | #D7DFE8 / #EAF1F8 | Borders between areas, row dividers |
| `line-strong` | #7D8AA1 | Field borders (3.5:1 on white) |
| `ink` | #0C142D | Main text |
| `muted` | #515E75 | Secondary text and labels (6.5:1) |
| `brand` / `brand-hover` | #072C99 / #051F70 | Primary buttons, links, selected items, logo (11.5:1) |
| `brand-soft` | #E8EEFC | Soft buttons, role chips |
| `success` on `success-soft` | #166534 on #DCFCE7 | "Active" status |
| `danger` on `danger-soft` | #B91C1C on #FEF2F2 | Errors, "Suspended" warnings |
| `warning` on `warning-soft` | #92400E on #FEF3C7 | Something getting late, e.g. a wait over 30 minutes on Today |
| `chart-1` … `chart-6` | #257DE0, #F47230, #00B894, #F2A600, #EE7FAC, #6A4CE2 | **Shapes only**, in this fixed order: chart series, and one colour per doctor in the calendar's week view with all doctors (a 4px left edge on each block). Never cycled: from the seventh person on, `line-strong` ("Others"). Always with the name written and a legend (validated with the dataviz palette check; below 3:1 on white, so never the only cue) |

### Type
Plus Jakarta Sans, self-hosted (`@fontsource-variable/plus-jakarta-sans`). There is no call to Google Fonts, which saves
bandwidth and avoids a third party. Page and section titles are set slightly tight (-0.02em).
| Use | Size / weight |
|---|---|
| Page title | 26px / 700 |
| Card figure | 28px / 700 |
| Body, buttons, menu | 15–16px / 400–600 |
| Labels, table headers, chips | 13–14px / 500–600 |

### Shapes and spacing
- **Corners:** cards, panels and dialogs 14px (`rounded-card`); buttons and inputs 10px; chips fully rounded.
- **Screen standard** (ADR 0012, `docs/design/screen-standard/`), on every page:
  - borders are 1px `line` (`panelClass` / `Card`), no blue button edge. Fields have a 1px `line-strong` border. Red and amber warnings
    keep a stronger 2px edge, and printed documents keep their black lines;
  - **one solid button per screen** (`solid`); the button on a ticket is `soft`; everything else is `quiet`;
  - **one ticket** (`TicketCard` in `src/features/board/Board.tsx`): number and time / patient / visit type or tests / at most
    two labels / one button. The whole ticket opens its page, which has every other action;
  - labels are grey for information, green for ready, red for urgent, critical and allergies. Urgent and Critical always show;
  - on Today and Laboratory tickets, Urgent and Critical are red words on the first line (`Signals`), Critical with a warning sign; Laboratory
    has no pills (ADR 0017);
  - **a long list** is one-line rows in groups that open and close (`RowGroup` and `CalmRow` in `src/features/board/CalmList.tsx`);
  - **the consultation** (`docs/design/screen-standard/4-consultation.png`): what is written on the left, allergies, vitals and
    last visit on the right (below on a phone); each row has one soft button; the rest is behind one link, "Add more";
    writing saves by itself, with a small "Saved";
  - on a phone, one step at a time, chosen with chips; a selected chip is soft, not solid.
- **Spacing:** steps of 4px. Page padding is 28–32px. Gaps between sections are 24px.
- **Buttons:**
  - primary (`solid`): navy-blue fill, white text; one per screen
  - `soft`: pale blue fill, blue text; the button on a ticket
  - secondary (`quiet`): white with a 1px `line` border; everything else
  - danger: white with a 1px red border
  - A link that acts as a button uses `buttonClass(variant, size)` from `src/components/ui/styles.ts`.

  All are at least 44px tall, or 36px for actions inside table rows, with the row providing the larger tap area.

### Layout
- **Every new or changed screen follows the screen standard** (`docs/design/screen-standard/README.md`).
- Side menu on the left (240px, `menu` background, 1px `line` edge) and content on the right. On a phone, the menu is one swipeable row above the content.
- The top of the menu shows the clinic: its logo (or the QlinicPal mark) and its name.

### Logo
- The QlinicPal mark (product owner's logo, 12 December 2026) is `src/components/ui/BrandMark.tsx`, and
  `public/favicon.svg` for the browser tab. It keeps its own two blues, #0100C8 and #0094FF, as a brand asset: they are
  used nowhere else, and the rule "tokens, never raw colours" applies to everything but the logo.
- Always shown with the name "QlinicPal" next to it (sign-in pages; the menu when the clinic has no logo of its own),
  at 32px. The mark is decorative (`aria-hidden`); the name is the text.
- **The menu** (ADR 0015) has two groups. **Patients**: Home (ADR 0020, so far for people with one role) · Today · Appointments · Patients · Laboratory · Pharmacy. **Clinic**: Stock ·
  Finance · Reports · Settings (with Staff). Each person sees only their own pages and starts on the first. The selected item is
  `menu-selected` with the same dark text. A small `Count` beside an item or a tab says how many wait for this person; zero is not shown.
- **Home** (ADR 0020): greeting and date, three number cards, the actions (one solid, two `quiet`, the rest under "More"), then "To follow
  up", at most five lines, each a link to its fix. Greeting and number cards are only on Home.
- **Today**: the title, **Check in** (the one solid button), the text tabs Queue and Backlog (with a doctor's consultations of earlier
  days; `TextTabs`, as on Laboratory), then the board: Expected · Waiting · With doctor · Done (ADR 0019), Waiting with an Unpaid filter. **Laboratory** has the same board with
  three lists: Requested · In lab · Ready (ADR 0018), the first two with a filter (`Filters`: words with a count, underlined when on).
  **Unpaid** is a bold amber word on the ticket (label tone `due`); paid is not said. A message with **Undo** stays ten seconds (`ToastBar`).
- **Pharmacy** (ADR 0014) has the same board: To pay · To give · Done, with **New sale** as the solid button.
- **Patient's page** (ADR 0014): the name, then sex, age and phone; **Book** as a link, **Check in** (or **Open visit**) solid, and ⋯.
  Below, the visits, one row each; beside them allergies (red), medicines, the next appointment and links to the rest. The
  other parts have their own title, a link back to the patient, and the allergies in red above (`?tab=`).
- Icons: `lucide-react`, 16px, next to the label, never instead of it (decorative, hidden from screen readers).
- The header holds a quick patient search (for people who may read patients; not on the patient list itself, which has
  its own), the bell, and the person's name: it opens My account, the lists they may only read, Language and Sign out.
