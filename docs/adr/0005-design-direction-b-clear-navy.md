# 0005 — Design direction B, "Clear navy", replaces direction A

- **Status:** accepted (product owner, December 2026); shapes changed on every page by ADR 0012 and ADR 0015, decision D (1px `line` borders, no blue
  button edge, one solid button per screen, 14px corners;
  `accent` is gone)
- **Context:** direction A ("Calme clinique": teal, Inter, thin grey borders) was approved for 00.07. The product owner
  then built a clickable prototype in Lovable (`Jeromejoko/qlinicpal-health-os`, sample data only, no backend) and
  approved its look for the real app. The prototype is used for **layout, flow, wording and visual design only**: none
  of its code or sample data is copied into this repository.
- **Decision:**
  - Colours: navy ink `#0C142D`, navy-blue brand `#072C99` for links, primary buttons and selected items, a bright
    blue accent `#0095F9` **for shapes only** (button edge, progress bars), a near-white page `#FBFDFE`.
    The prototype's bright blue is too light for text or for white text on it (3.2:1), so text and buttons use the
    navy-blue instead (11.5:1).
  - Type: Plus Jakarta Sans, **self-hosted** (`@fontsource-variable/plus-jakarta-sans`, OFL licence). The prototype
    loads it from Google Fonts; we do not, to keep no third party in the page and to respect the security policy
    (`font-src 'self'`). Font files are never inlined into the CSS (`vite.config.ts`, `assetsInlineLimit`).
  - Shapes: cards with a 2px navy outline and 20px corners; buttons and fields with 10px corners and 2px borders;
    the primary button has a blue edge underneath that it presses into on hover and click (no movement when the
    person asks for reduced motion).
  - Token names do not change (`canvas`, `surface`, `line`, `ink`, `muted`, `brand`, …), so screens keep working;
    `accent` and `radius-card` are new. Shared looks live in `src/components/ui/styles.ts` (`buttonClass`, `cardClass`).
- **Consequences:** every screen changes look in one pull request, with no change to behaviour, data or permissions.
  Field borders are 3.5:1 against white (they were 1.5:1). The rules in docs/05 (44px tap targets, 4.5:1 text
  contrast, French fits) are unchanged. Some one-off controls (choice chips, time slots) keep 1px borders until the
  screen-by-screen touch-ups (TD-186).
