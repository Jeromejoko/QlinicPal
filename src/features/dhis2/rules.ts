import type { TranslationKey } from "@/lib/i18n";
import type { Counter, FormLine, Rule } from "./api";

// 11.12: a form line as it is edited (text fields), and back to what the server checks (private.health_rule).

export interface DraftLine {
  key: string;
  id?: string;
  name: string;
  de: string;
  coc: string;
  counter: Counter | "";
  sex: "" | "female" | "male";
  ageUnit: "years" | "months";
  ageFrom: string;
  ageTo: string;
  visitTypes: string[];
  icd10: string;
  confirmed: boolean;
  testIds: string[];
  positive: boolean;
  outcomes: ("referred" | "transferred")[];
}

let next = 0;
const newKey = () => `l${++next}`;

export function emptyDraft(): DraftLine {
  return { key: newKey(), name: "", de: "", coc: "", counter: "", sex: "", ageUnit: "years", ageFrom: "", ageTo: "",
    visitTypes: [], icd10: "", confirmed: false, testIds: [], positive: false, outcomes: ["referred", "transferred"] };
}

export function toDraft(line: FormLine): DraftLine {
  const r = line.rule;
  const min = r?.age_min_months;
  const max = r?.age_max_months;
  const years = (min === undefined || min % 12 === 0) && (max === undefined || max % 12 === 0);
  const show = (m: number | undefined) => (m === undefined ? "" : String(years ? m / 12 : m));
  return {
    ...emptyDraft(), id: line.id, name: line.name, de: line.data_element_uid ?? "", coc: line.category_option_combo_uid ?? "",
    counter: r?.counter ?? "", sex: r?.sex ?? "", ageUnit: years ? "years" : "months", ageFrom: show(min), ageTo: show(max),
    visitTypes: r?.visit_types ?? [], icd10: (r?.icd10 ?? []).join(", "), confirmed: r?.certainty === "confirmed",
    testIds: r?.test_ids ?? [], positive: r?.result === "positive", outcomes: r?.outcomes ?? ["referred", "transferred"],
  };
}

const months = (text: string, unit: DraftLine["ageUnit"]) => {
  if (!text.trim()) return undefined;
  const n = Number(text);
  // Not a whole number: the same answer as the server's (error.INVALID_RULE), not a guess.
  if (!Number.isInteger(n)) throw new Error("INVALID_RULE");
  return n * (unit === "years" ? 12 : 1);
};

export function toRule(d: DraftLine): Rule | null {
  if (!d.counter) return null;
  const rule: Rule = { counter: d.counter };
  if (d.sex) rule.sex = d.sex;
  const min = months(d.ageFrom, d.ageUnit);
  const max = months(d.ageTo, d.ageUnit);
  if (min !== undefined && min !== 0) rule.age_min_months = min;
  if (max !== undefined) rule.age_max_months = max;
  if (d.counter === "visits" && d.visitTypes.length) rule.visit_types = d.visitTypes;
  if (d.counter === "diagnoses") {
    rule.icd10 = d.icd10.split(/[,;\n]/).map((s) => s.trim()).filter(Boolean);
    if (d.confirmed) rule.certainty = "confirmed";
  }
  if (d.counter === "lab_tests") {
    rule.test_ids = d.testIds;
    rule.result = d.positive ? "positive" : "any";
  }
  if (d.counter === "referrals") rule.outcomes = d.outcomes;
  return rule;
}

export const toLine = (d: DraftLine): FormLine => ({
  ...(d.id ? { id: d.id } : {}), name: d.name.trim(), data_element_uid: d.de.trim() || null,
  category_option_combo_uid: d.coc.trim() || null, rule: toRule(d),
});

type T = (key: TranslationKey, params?: Record<string, string | number>) => string;

/** "Diagnoses (ICD-10) · B50-B54 · confirmed · F · under 5 y": what a line counts, in one line. */
export function ruleSummary(rule: Rule | null, t: T): string {
  if (!rule) return t("dhis2.rule.byHand");
  const parts = [t(`dhis2.counter.${rule.counter}`)];
  if (rule.visit_types?.length) parts.push(rule.visit_types.map((v) => t(`visitType.${v}` as TranslationKey)).join(", "));
  if (rule.icd10?.length) parts.push(rule.icd10.join(", "));
  if (rule.certainty) parts.push(t("dhis2.sum.confirmed"));
  if (rule.test_ids) parts.push(t("dhis2.sum.tests", { n: rule.test_ids.length }));
  if (rule.result === "positive") parts.push(t("dhis2.sum.positive"));
  const only = rule.counter === "referrals" && rule.outcomes?.length === 1 ? rule.outcomes[0] : undefined;
  if (only) parts.push(t(`dhis2.rule.${only}`));
  if (rule.sex) parts.push(t(`patients.sex.${rule.sex}`));
  const min = rule.age_min_months;
  const max = rule.age_max_months;
  if (min !== undefined || max !== undefined) {
    const years = (min === undefined || min % 12 === 0) && (max === undefined || max % 12 === 0);
    const age = (m: number) => (years ? t("dhis2.sum.years", { n: m / 12 }) : t("dhis2.sum.months", { n: m }));
    if (min !== undefined && max !== undefined) parts.push(t("dhis2.sum.between", { from: age(min), to: age(max) }));
    else if (max !== undefined) parts.push(t("dhis2.sum.under", { to: age(max) }));
    else parts.push(t("dhis2.sum.over", { from: age(min!) }));
  }
  return parts.join(" · ");
}
