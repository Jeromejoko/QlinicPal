import type { OpsKey } from "./ops.en";

export const opsFr: Record<OpsKey, string> = {
  "reagents.missingTests": "{count} examen(s) ne disent pas quel stock ils utilisent : enregistrer leur résultat ne sort rien du stock.",
  "reagents.noneBadge": "Aucun réactif",
  "extraUse.button": "Noter une utilisation en plus",
  "extraUse.buttonFor": "Noter une utilisation en plus · {test}",
  "extraUse.title": "Réactifs utilisés à nouveau pour {test}",
  "extraUse.intro": "Pour une reprise ou un test raté. Ces quantités sortent du stock du laboratoire :",
  "extraUse.reason": "Pourquoi",
  "extraUse.rerun": "Reprise",
  "extraUse.failed": "Test raté",
  "extraUse.note": "Note (facultatif)",
  "extraUse.save": "Noter l'utilisation",
  "extraUse.cancel": "Annuler",
  "extraUse.done": "Noté : {items}.",
  "extraUse.short": "{item} : {missing} manquant",
  "extraUse.noLab": "Pas d'emplacement laboratoire : ce qui a été utilisé est noté comme manquant.",
};
