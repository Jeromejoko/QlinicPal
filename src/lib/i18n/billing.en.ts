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
  "patientBill.notForVisit": "Not for a visit",
  "patientBill.newTitle": "New bill",
  "patientBill.newIntro": "For a certificate, a copy of the record or another service from the price list, when the patient has no open visit. If the patient is checked in, the bill goes on the visit.",
  "patientBill.start": "Start the bill",
  "patientBill.backToFile": "Back to the patient file",
  "medicine.add": "Add medicine",
  "medicine.addTitle": "Add a medicine",
  "medicine.name": "Name",
  "medicine.nameHint": "Name, strength and form, e.g. Amoxicilline 500 mg gélule",
  "medicine.code": "Code (optional)",
  "medicine.unit": "Unit",
  "medicine.unitHint": "e.g. tablet, capsule, bottle",
  "medicine.minLevel": "Minimum in stock",
  "medicine.price": "Selling price per unit ({currency})",
  "medicine.priceRequired": "Enter a selling price above 0.",
  "medicine.nameRequired": "Enter the medicine's name and unit.",
  "medicine.firstTitle": "First delivery (optional)",
  "medicine.firstHint": "Received into this pharmacy now.",
  "medicine.quantity": "Quantity",
  "medicine.batch": "Batch number",
  "medicine.expiry": "Expiry date",
  "medicine.firstIncomplete": "For a first delivery, enter the quantity, batch number and expiry date.",
  "medicine.save": "Add the medicine",
  "medicine.cancel": "Cancel",
  "medicine.added": "{item} added, sold at {price}.",
  "medicine.noPrice": "No price",
  "medicine.setPrice": "Set price",
  "medicine.changePrice": "Change",
  "medicine.priceFor": "Selling price of {item} ({currency})",
  "medicine.savePrice": "Save",
  "medicine.unpriced": "{count} medicine(s) have no selling price: they cannot be sold or added to bills until you set one.",
} as const;

export type BillingKey = keyof typeof billingEn;
