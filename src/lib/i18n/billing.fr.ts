import type { BillingKey } from "./billing.en";

export const billingFr: Record<BillingKey, string> = {
  "checkInBilling.title": "Facturé à l'arrivée",
  "checkInBilling.intro": "Pour chaque type de visite, la prestation ajoutée à la facture du patient à son arrivée. Les examens et les médicaments s'ajoutent quand ils sont demandés ou remis.",
  "checkInBilling.none": "Rien (la caisse l'ajoute)",
  "checkInBilling.noPrice": "sans prix",
  "checkInBilling.saved": "Enregistré.",
  "checkInBilling.labOnly": "Les visites « examens uniquement » sont facturées par leurs examens.",
  "patientBill.notForVisit": "Hors visite",
  "patientBill.newTitle": "Nouvelle facture",
  "patientBill.newIntro": "Pour un certificat, une copie du dossier ou un autre acte de la liste des prix, quand le patient n'a pas de visite en cours. Si le patient est enregistré, la facture va sur la visite.",
  "patientBill.start": "Commencer la facture",
  "patientBill.backToFile": "Retour au dossier du patient",
};
