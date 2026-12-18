import { beforeAll, describe, expect, it } from "vitest";
import type { Receipt } from "@/features/billing/billing-api";
import { receiptPhone, receiptText } from "@/features/billing/receipt-text";
import { loadArea } from "@/lib/i18n";

// 04.12: the text of a receipt sent on WhatsApp. Synthetic patient and clinic.
beforeAll(async () => {
  await Promise.all([loadArea("messages", "fr"), loadArea("messages", "en")]);
});

const receipt = (over: Partial<Receipt> = {}, due = 0): Receipt => ({
  id: "r-1", receiptNumber: "ESP-REC-2027-000012", currency: "XAF", totalMinor: 15000, receivedAt: "2027-03-16T13:30:00Z",
  receivedBy: "Carl Cashier", reversedAt: null, clinic: { name: "Clinique Espoir", logoPath: null },
  site: { name: "Akwa", address: null, phone: null, timezone: "Africa/Douala" },
  patient: { patientNumber: "ESP-000001", familyName: "Ngo Testa", givenNames: "Hélène" }, counterSale: false, buyerName: null,
  parts: [{ method: "cash", provider: null, reference: null, amountMinor: 15000 }],
  invoices: [{ items: [{ description: "Test VIH" }], dueMinor: due } as unknown as Receipt["invoices"][number]],
  contact: { whatsappPhone: null, phone: null, language: null }, ticket: null, waiver: null, ...over,
});
const plain = (s: string) => s.replace(/\u202f|\u00a0/g, " ");

describe("receipt text (04.12, rule 1)", () => {
  it("names the clinic, number, site date and time, amount and balance, in the patient's language", () => {
    expect(plain(receiptText(receipt(), "fr"))).toBe(
      "Bonjour, ici Clinique Espoir. Reçu ESP-REC-2027-000012 du 16 mars 2027 à 14:30 : 15 000 FCFA reçus. Facture réglée. Merci.");
    expect(plain(receiptText(receipt({}, 5000), "en"))).toBe(
      "Hello, this is Clinique Espoir. Receipt ESP-REC-2027-000012 of 16 March 2027 at 14:30: FCFA 15,000 received. Still to pay: FCFA 5,000. Thank you.");
  });

  it("says Waived for a waived visit's 0 receipt, never the reason (03.08-queue-fixes.md)", () => {
    const waived = receipt({ totalMinor: 0, waiver: { reason: "Indigent patient", approvedBy: "Owner", requestedBy: "Desk", approvedAt: null } });
    expect(plain(receiptText(waived, "en"))).toBe(
      "Hello, this is Clinique Espoir. Receipt ESP-REC-2027-000012 of 16 March 2027 at 14:30: waived, nothing to pay. Thank you.");
    expect(receiptText(waived, "fr")).toContain("exonéré, rien à payer");
    expect(receiptText(waived, "fr")).not.toContain("Indigent");
  });

  it("never names a service, test or the patient", () => {
    for (const lang of ["fr", "en"] as const) {
      const text = receiptText(receipt({}, 5000), lang);
      expect(text).not.toMatch(/VIH|Ngo Testa|Hélène|ESP-000001/);
    }
  });

  it("fills in the agreed WhatsApp number first, then the main phone, else nothing (rule 3)", () => {
    expect(receiptPhone(receipt({ contact: { whatsappPhone: "+237677000456", phone: "+237699000123", language: "fr" } }))).toBe("+237677000456");
    expect(receiptPhone(receipt({ contact: { whatsappPhone: null, phone: "+237699000123", language: null } }))).toBe("+237699000123");
    expect(receiptPhone(receipt())).toBe("");
  });
});
