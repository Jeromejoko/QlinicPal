import { describe, expect, it } from "vitest";
import { buildXlsx, columnName, crc32, sheetNames } from "@/features/reports/xlsx";

/** Reads the files of a stored zip back, checking each CRC. */
function unzip(bytes: Uint8Array): Record<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const files: Record<string, string> = {};
  let at = 0;
  while (view.getUint32(at, true) === 0x04034b50) {
    expect(view.getUint16(at + 8, true)).toBe(0);
    const crc = view.getUint32(at + 14, true);
    const size = view.getUint32(at + 18, true);
    const nameLength = view.getUint16(at + 26, true);
    const name = new TextDecoder().decode(bytes.slice(at + 30, at + 30 + nameLength));
    const data = bytes.slice(at + 30 + nameLength, at + 30 + nameLength + size);
    expect(crc32(data)).toBe(crc);
    files[name] = new TextDecoder().decode(data);
    at += 30 + nameLength + size;
  }
  expect(view.getUint32(bytes.length - 22, true)).toBe(0x06054b50);
  expect(view.getUint16(bytes.length - 22 + 10, true)).toBe(Object.keys(files).length);
  return files;
}

describe("Excel files (09.14)", () => {
  it("names columns and sheets the way Excel accepts", () => {
    expect([0, 25, 26, 27, 701, 702].map(columnName)).toEqual(["A", "Z", "AA", "AB", "ZZ", "AAA"]);
    expect(crc32(new TextEncoder().encode("123456789"))).toBe(0xcbf43926);
    expect(sheetNames(["Par jour", "Par jour", "Recettes: services/catégories [2026] et beaucoup plus", ""]))
      .toEqual(["Par jour", "Par jour 2", "Recettes  services catégories", "Sheet 4"]);
  });

  it("makes a workbook with every required part; text is escaped and numbers stay numbers", () => {
    const files = unzip(buildXlsx([
      { name: "Résumé", rows: [["Rapport", "Recettes"], ["Montant (XAF)", 42000], [null, "=SUM(A1)"]], boldRows: [0] },
      { name: "Par prestation", rows: [["Prestation", "Quantité"], ["Écho <abdomen> & \"pelvis\"", 2.5]] },
    ]));
    expect(Object.keys(files)).toEqual(["[Content_Types].xml", "_rels/.rels", "xl/workbook.xml", "xl/_rels/workbook.xml.rels",
      "xl/styles.xml", "xl/worksheets/sheet1.xml", "xl/worksheets/sheet2.xml"]);
    expect(files["xl/workbook.xml"]).toContain('<sheet name="Résumé" sheetId="1" r:id="rId1"/>');
    const one = files["xl/worksheets/sheet1.xml"]!;
    expect(one).toContain('<c r="A1" s="1" t="inlineStr"><is><t xml:space="preserve">Rapport</t></is></c>');
    expect(one).toContain('<c r="B2"><v>42000</v></c>');
    // A cell that looks like a formula is only text.
    expect(one).toContain('<c r="B3" t="inlineStr"><is><t xml:space="preserve">=SUM(A1)</t></is></c>');
    expect(one).not.toContain("<f>");
    expect(files["xl/worksheets/sheet2.xml"]).toContain("Écho &lt;abdomen&gt; &amp; &quot;pelvis&quot;");
    expect(files["xl/worksheets/sheet2.xml"]).toContain("<v>2.5</v>");
  });
});
