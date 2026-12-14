/**
 * Backlog 14 Dec 2026, Phase 2 (billing and pharmacy): texts of those screens. A separate file per language, downloaded
 * with those screens only, so the main language file stays within its size budget (TD-201). Same rules as en.ts: French
 * must exist for every key (tests/unit/i18n.test.ts).
 */
export const billingEn = {
  "checkInBilling.title": "Billed at check-in",
  "checkInBilling.intro": "For each type of visit, the service added to the patient's bill when they are checked in. Lab tests and medicines are added when they are ordered or given out.",
  "checkInBilling.none": "Nothing (the cashier adds it)",
  "checkInBilling.noPrice": "no price",
  "checkInBilling.saved": "Saved.",
  "checkInBilling.labOnly": "\"Lab only\" visits are billed for their tests.",
} as const;

export type BillingKey = keyof typeof billingEn;
