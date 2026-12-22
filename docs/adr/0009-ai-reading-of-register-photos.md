# 0009 — AI reading of paper register photos (deviation)

- **Status:** accepted for development, 18 December 2026; legal and patient-notice review settled on 20 December 2026;
  **zero data retention not yet in place** (correction of 22 December 2026, see *Review outcome*); no real page is sent
  until it is, then only after the pilot below
- **Context:** clinics move from paper register books to QlinicPal (02.12). Typing a book of thousands of lines is the
  main obstacle; the product owner asked for photos of whole pages to be read by an AI vision model, with every row
  checked by staff. docs/02-Software-Architecture.md says "Do not send medical content to telemetry or AI tools" and
  lists AI features as deferred "until privacy, clinical evaluation, consent and provider review". Register pages hold
  names, phone numbers and short histories, so this is a deviation.
- **Decision:**
  - The photo import works fully without AI: staff type the rows beside the page image. AI reading is an option on top.
  - AI reading is **off by default**. Only a clinic owner can turn it on (Settings → Register import), and the database
    records who and when. With it off, the server function refuses before reading any file.
  - The page is sent from the server (Supabase Edge Function `register-page-read`), never from the browser, to the
    provider set on the server (`VISION_PROVIDER`: `off`, `anthropic` or `fake` for tests; `VISION_MODEL`). The key is a
    server secret. Default model `claude-opus-5-5` (Anthropic API: no training on API data under commercial terms;
    zero data retention requires an agreement with Anthropic, available for this model).
  - Only the page and fixed instructions are sent; the model returns the template fields with a confidence per field.
    No page image or text goes to logs, telemetry or error reports; only token counts are kept, for cost.
  - Nothing read by the model is imported without a person confirming or correcting every row (server-enforced).
  - No automatic switch to another model: the provider's server-side fallbacks are not used, so pages only ever go to the
    one model the operator configured (and agreed retention terms for). A refused or failed reading is shown to staff,
    who retry or type the rows.
  - Cost (Anthropic list prices, December 2026: image at most 2 576 px ≈ 4 800 input tokens plus about 1 000 for the
    instructions; about 3 000–5 000 output tokens for a full page, the model's reasoning included, at effort "medium"):
    about US$0.09–0.13 per page with the default model, ≈ US$0.06 with
    `claude-sonnet-5-5`, under US$0.01 with `claude-haiku-5-5` (accuracy not measured). A 200-page book ≈ US$25 with
    the default. Token counts per page are stored (`import_pages`) so the real cost can be checked.
- **Before production use (as first written):** confirm with local counsel whether sending patient pages to a
  provider outside Cameroon is allowed and under which contract (cross-border health data, open decision in docs/02 §14);
  sign the provider's zero-data-retention terms; decide whether patients must be informed or consent; measure the reader
  on synthetic handwritten pages before relying on its confidence (TD-243).
- **Review outcome (20 December 2026):** the product owner confirmed that these are settled:
  - **Legal review:** sending patient register pages to the provider outside Cameroon is cleared.
  - **Retention:** ~~the provider's zero-data-retention terms are agreed for the account whose key is set on the
    server.~~ **Corrected 22 December 2026:** not yet. Zero data retention was requested from Anthropic on 21 December
    2026 for the organization "Qola Health", workspace "QlinicPal" (30-day retention until then). Until Anthropic
    confirms it, no key is set on the server and AI reading stays off.
  - **Patients:** the question of informing patients or asking consent is settled by the clinic.

  The signed documents and the wording given to patients are kept in the clinic's records, not in this repository.
  Only the account covered by the retention agreement may have its key in `ANTHROPIC_API_KEY`; a new provider, model
  family or account needs this review again.

  Still open (TD-243): Anthropic's confirmation of zero data retention (above), then the **pilot**. About 20 real pages are read and corrected by staff, and the counts the review
  screen keeps for each row (confirmed as read, corrected, rejected) are compared. Then the highlight threshold is set
  from them. Until then the owner keeps the threshold at its default or higher, and every row is still checked by a
  person (server-enforced, unchanged).
- **Consequences:** the clinic chooses between typing (slower, no data leaves) and AI reading (faster, data goes to the
  provider). The provider can be changed by server settings; another provider needs a new adapter and the same review.
