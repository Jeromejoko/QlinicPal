// 11.12: DHIS2 files. Reading a data set definition into form lines, and writing an approved report as a DHIS2
// data value set (JSON, CSV). Pure functions, no network: the clinic downloads and uploads the files itself (phase 1).

/** A DHIS2 id: a letter, then 10 letters or digits. */
export const DHIS2_UID = /^[A-Za-z][A-Za-z0-9]{10}$/;

export interface ParsedLine { name: string; data_element_uid: string; category_option_combo_uid: string | null }
export interface ParsedDataSet { name: string; data_set_uid: string | null; lines: ParsedLine[] }

type J = Record<string, unknown>;
const obj = (v: unknown): J | null => (v && typeof v === "object" && !Array.isArray(v) ? (v as J) : null);
const arr = (v: unknown): unknown[] => (Array.isArray(v) ? v : []);
const str = (v: unknown): string | null => (typeof v === "string" && v.trim() ? v.trim() : null);
const uid = (v: unknown): string | null => { const s = str(v); return s && DHIS2_UID.test(s) ? s : null; };

export type ParseError = "not_json" | "not_a_data_set" | "not_monthly" | "no_lines";
export class DataSetError extends Error {
  constructor(readonly code: ParseError) { super(code); }
}

/**
 * Accepts either the answer of
 * `GET /api/dataSets/<id>?fields=id,name,periodType,dataSetElements[dataElement[id,name,categoryCombo[categoryOptionCombos[id,name]]]]`
 * or a metadata export (`dataSets`, `dataElements`, `categoryCombos`, `categoryOptionCombos`) holding one data set.
 * Every data element × category option combo becomes a line; "default" combos give the data element's name alone.
 */
export function parseDataSet(text: string): ParsedDataSet {
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    throw new DataSetError("not_json");
  }
  const root = obj(json);
  if (!root) throw new DataSetError("not_a_data_set");
  const dataSet = Array.isArray(root.dataSets) ? obj(root.dataSets[0]) : root;
  if (!dataSet || !Array.isArray(dataSet.dataSetElements)) throw new DataSetError("not_a_data_set");
  if (dataSet.periodType !== undefined && dataSet.periodType !== "Monthly") throw new DataSetError("not_monthly");

  // A metadata export lists elements and combos apart, by id.
  const elements = new Map(arr(root.dataElements).map(obj).filter(Boolean).map((e) => [str(e!.id), e!] as const));
  const combos = new Map(arr(root.categoryCombos).map(obj).filter(Boolean).map((c) => [str(c!.id), c!] as const));
  const optionCombos = arr(root.categoryOptionCombos).map(obj).filter(Boolean) as J[];

  const lines: ParsedLine[] = [];
  const seen = new Set<string>();
  for (const entry of arr(dataSet.dataSetElements)) {
    const ref = obj(obj(entry)?.dataElement);
    const de = ref && (elements.get(str(ref.id)) ?? ref);
    const deUid = uid(de?.id);
    if (!de || !deUid) continue;
    const deName = str(de.displayName) ?? str(de.name) ?? deUid;
    const comboRef = obj(obj(entry)?.categoryCombo) ?? obj(de.categoryCombo);
    const combo = comboRef && (combos.get(str(comboRef.id)) ?? comboRef);
    let cocs = arr(combo?.categoryOptionCombos).map(obj).filter(Boolean) as J[];
    if (cocs.length && cocs.every((c) => !str(c.name)) && combo) {
      cocs = cocs.map((c) => optionCombos.find((o) => o.id === c.id) ?? c);
    }
    if (!cocs.length && combo) cocs = optionCombos.filter((o) => str(obj(o.categoryCombo)?.id) === str(combo.id));
    const options = cocs.map((c) => ({ id: uid(c.id), name: str(c.displayName) ?? str(c.name) })).filter((c) => c.id);
    if (!options.length) options.push({ id: null, name: null });
    for (const c of options) {
      const k = `${deUid}.${c.id ?? ""}`;
      if (seen.has(k)) continue;
      seen.add(k);
      const plain = !c.name || c.name === "default";
      lines.push({ name: (plain ? deName : `${deName} — ${c.name}`).slice(0, 200), data_element_uid: deUid, category_option_combo_uid: c.id });
    }
  }
  if (!lines.length) throw new DataSetError("no_lines");
  return {
    name: (str(dataSet.displayName) ?? str(dataSet.name) ?? "DHIS2").slice(0, 120),
    data_set_uid: uid(dataSet.id),
    lines,
  };
}

export interface ReportLine {
  id: string; name: string; data_element_uid: string | null; category_option_combo_uid: string | null;
  computed: number | null; value: number | null;
}
/** The figure sent: the correction if there is one, else the computed figure (null: nothing to send). */
export const figureOf = (l: Pick<ReportLine, "computed" | "value">): number | null => l.value ?? l.computed;

/** "2026-11-01" → "202611" (a DHIS2 monthly period). */
export const periodCode = (period: string) => period.slice(0, 7).replace("-", "");

export interface DataValueSet {
  dataSet?: string; period: string; orgUnit: string; completeDate: string;
  dataValues: { dataElement: string; categoryOptionCombo?: string; value: string }[];
}

/** Lines without a DHIS2 data element or without a figure are left out. */
export function dataValueSet(input: { period: string; orgUnit: string; dataSetUid: string | null; approvedAt: string;
  lines: ReportLine[] }): DataValueSet {
  return {
    ...(input.dataSetUid ? { dataSet: input.dataSetUid } : {}),
    period: periodCode(input.period),
    orgUnit: input.orgUnit,
    completeDate: input.approvedAt.slice(0, 10),
    dataValues: input.lines.filter((l) => l.data_element_uid && figureOf(l) !== null).map((l) => ({
      dataElement: l.data_element_uid!,
      ...(l.category_option_combo_uid ? { categoryOptionCombo: l.category_option_combo_uid } : {}),
      value: String(figureOf(l)),
    })),
  };
}

/** DHIS2's CSV data value import: dataelement, period, orgunit, catoptcombo, attroptcombo, value, ... */
export function dataValueCsv(set: DataValueSet): string {
  const header = "dataelement,period,orgunit,catoptcombo,attroptcombo,value,storedby,lastupdated,comment,followup";
  const rows = set.dataValues.map((v) => [v.dataElement, set.period, set.orgUnit, v.categoryOptionCombo ?? "", "", v.value, "", "", "", ""].join(","));
  return [header, ...rows].join("\r\n") + "\r\n";
}

/** Lines that will not be in the file, and why. */
export function leftOut(lines: ReportLine[]) {
  return {
    noId: lines.filter((l) => !l.data_element_uid).length,
    noFigure: lines.filter((l) => l.data_element_uid && figureOf(l) === null).length,
  };
}
