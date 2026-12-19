import { describe, expect, it } from "vitest";
import { dataValueCsv, dataValueSet, DataSetError, leftOut, parseDataSet, periodCode, type ReportLine } from "@/features/dhis2/dhis2";

/* 11.12: reading a DHIS2 data set definition and writing a data value set. Synthetic ids only. */
const DS = "DsAbcdefgh1";
const DE1 = "DeConsult01";
const DE2 = "DeMalaria01";
const CC = "CcSexAge001";
const COC = ["CoFemUnder5", "CoMalUnder5"];
const DEFAULT_COC = "CoDefault01";

describe("reading a DHIS2 data set (11.12)", () => {
  it("reads the dataSets API answer: one line per data element and combo, 'default' gives the element's name", () => {
    const answer = {
      id: DS, name: "Rapport mensuel fictif", periodType: "Monthly",
      dataSetElements: [
        { dataElement: { id: DE1, name: "Consultations", categoryCombo: { categoryOptionCombos: [
          { id: COC[0], name: "Féminin, <5 ans" }, { id: COC[1], name: "Masculin, <5 ans" }] } } },
        { dataElement: { id: DE2, name: "Paludisme confirmé", categoryCombo: { categoryOptionCombos: [{ id: DEFAULT_COC, name: "default" }] } } },
        { dataElement: { id: "bad", name: "Ignoré" } },
      ],
    };
    expect(parseDataSet(JSON.stringify(answer))).toEqual({
      name: "Rapport mensuel fictif", data_set_uid: DS, lines: [
        { name: "Consultations — Féminin, <5 ans", data_element_uid: DE1, category_option_combo_uid: COC[0] },
        { name: "Consultations — Masculin, <5 ans", data_element_uid: DE1, category_option_combo_uid: COC[1] },
        { name: "Paludisme confirmé", data_element_uid: DE2, category_option_combo_uid: DEFAULT_COC },
      ] });
  });

  it("reads a metadata export, where elements and combos are listed apart", () => {
    const meta = {
      dataSets: [{ id: DS, name: "Export fictif", periodType: "Monthly", dataSetElements: [{ dataElement: { id: DE1 } }] }],
      dataElements: [{ id: DE1, name: "Consultations", categoryCombo: { id: CC } }],
      categoryCombos: [{ id: CC, name: "Sexe et âge" }],
      categoryOptionCombos: [{ id: COC[0], name: "Féminin, <5 ans", categoryCombo: { id: CC } },
        { id: COC[1], name: "Masculin, <5 ans", categoryCombo: { id: CC } }, { id: DEFAULT_COC, name: "default", categoryCombo: { id: "Other000001" } }],
    };
    expect(parseDataSet(JSON.stringify(meta)).lines.map((l) => l.category_option_combo_uid)).toEqual(COC);
  });

  it("refuses what is not a monthly DHIS2 data set", () => {
    const code = (text: string) => { try { parseDataSet(text); return null; } catch (e) { return (e as DataSetError).code; } };
    expect(code("{not json")).toBe("not_json");
    expect(code("[1, 2]")).toBe("not_a_data_set");
    expect(code(JSON.stringify({ name: "Liste" }))).toBe("not_a_data_set");
    expect(code(JSON.stringify({ id: DS, periodType: "Quarterly", dataSetElements: [] }))).toBe("not_monthly");
    expect(code(JSON.stringify({ id: DS, periodType: "Monthly", dataSetElements: [{ dataElement: { id: "x" } }] }))).toBe("no_lines");
  });
});

describe("writing a data value set (11.12)", () => {
  const lines: ReportLine[] = [
    { id: "1", name: "Consultations F", data_element_uid: DE1, category_option_combo_uid: COC[0]!, computed: 12, value: null },
    { id: "2", name: "Consultations M", data_element_uid: DE1, category_option_combo_uid: COC[1]!, computed: 9, value: 11 },
    { id: "3", name: "Paludisme", data_element_uid: DE2, category_option_combo_uid: null, computed: 0, value: null },
    { id: "4", name: "Décès (à la main)", data_element_uid: "DeDeaths001", category_option_combo_uid: null, computed: null, value: null },
    { id: "5", name: "Sans id", data_element_uid: null, category_option_combo_uid: null, computed: 4, value: null },
  ];
  const set = dataValueSet({ period: "2026-11-01", orgUnit: "OuSiteA0001", dataSetUid: DS, approvedAt: "2026-12-03T09:15:00Z", lines });

  it("sends the correction when there is one, zeros included, as text; leaves out lines without id or figure", () => {
    expect(periodCode("2026-01-01")).toBe("202601");
    expect(set).toEqual({ dataSet: DS, period: "202611", orgUnit: "OuSiteA0001", completeDate: "2026-12-03", dataValues: [
      { dataElement: DE1, categoryOptionCombo: COC[0], value: "12" },
      { dataElement: DE1, categoryOptionCombo: COC[1], value: "11" },
      { dataElement: DE2, value: "0" },
    ] });
    expect(leftOut(lines)).toEqual({ noId: 1, noFigure: 1 });
    // Nothing about patients, corrections' reasons or line names goes in the file.
    expect(JSON.stringify(set)).not.toMatch(/Consultations|Paludisme|reason/);
  });

  it("writes DHIS2's CSV columns", () => {
    expect(dataValueCsv(set).split("\r\n")).toEqual([
      "dataelement,period,orgunit,catoptcombo,attroptcombo,value,storedby,lastupdated,comment,followup",
      `${DE1},202611,OuSiteA0001,${COC[0]},,12,,,,`,
      `${DE1},202611,OuSiteA0001,${COC[1]},,11,,,,`,
      `${DE2},202611,OuSiteA0001,,,0,,,,`,
      "",
    ]);
  });
});
