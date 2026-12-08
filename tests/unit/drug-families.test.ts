import { describe, expect, it } from "vitest";
import { DRUG_FAMILIES, familiesOfAllergy, familiesOfMedicine, sameDrugFamily } from "@/features/clinical/drug-families";
import { allergyMatches } from "@/features/clinical/icd10-starter";

const ids = (fs: { id: string }[]) => fs.map((f) => f.id);

describe("drug families (TD-083)", () => {
  it("is well formed: unique ids, lowercase stems without accents, related families exist", () => {
    const all = new Set(DRUG_FAMILIES.map((f) => f.id));
    expect(all.size).toBe(DRUG_FAMILIES.length);
    for (const f of DRUG_FAMILIES) {
      for (const s of [...f.names, ...f.members, ...(f.exact ?? [])]) expect(s).toMatch(/^[a-z0-9 ]{3,}$/);
      for (const r of f.related ?? []) expect(all.has(r)).toBe(true);
    }
  });

  it("knows the family of a medicine, in French or English, generic or brand", () => {
    expect(ids(familiesOfMedicine("Amoxicilline 500 mg"))).toEqual(["penicillins"]);
    expect(ids(familiesOfMedicine("Amoxicillin + clavulanic acid"))).toEqual(["penicillins"]);
    expect(ids(familiesOfMedicine("Augmentin"))).toEqual(["penicillins"]);
    expect(ids(familiesOfMedicine("Ceftriaxone 1 g IM"))).toEqual(["cephalosporins"]);
    expect(ids(familiesOfMedicine("Cotrimoxazole"))).toEqual(["sulfonamides"]);
    expect(ids(familiesOfMedicine("Co-trimoxazole"))).toEqual(["sulfonamides"]);
    expect(ids(familiesOfMedicine("Sulfadoxine-pyriméthamine"))).toEqual(["sulfonamides"]);
    expect(ids(familiesOfMedicine("Ibuprofène 400 mg"))).toEqual(["nsaids"]);
    expect(ids(familiesOfMedicine("Acide acétylsalicylique"))).toEqual(["nsaids"]);
    expect(ids(familiesOfMedicine("Ciprofloxacine"))).toEqual(["quinolones"]);
    expect(ids(familiesOfMedicine("Azithromycine"))).toEqual(["macrolides"]);
    expect(ids(familiesOfMedicine("Doxycycline"))).toEqual(["tetracyclines"]);
    expect(ids(familiesOfMedicine("Tramadol"))).toEqual(["opioids"]);
    expect(ids(familiesOfMedicine("Paracétamol"))).toEqual([]);
    expect(ids(familiesOfMedicine("Artéméther-luméfantrine"))).toEqual([]);
  });

  it("does not take a salt for a family (ferrous or morphine sulfate is not a sulfonamide)", () => {
    expect(ids(familiesOfMedicine("Sulfate ferreux 200 mg"))).toEqual([]);
    expect(ids(familiesOfMedicine("Morphine sulfate"))).toEqual(["opioids"]);
  });

  it("knows the family an allergy points to, by its name or by one of its medicines", () => {
    expect(ids(familiesOfAllergy("Pénicilline"))).toEqual(["penicillins"]);
    expect(ids(familiesOfAllergy("Penicillins (rash)"))).toEqual(["penicillins"]);
    expect(ids(familiesOfAllergy("Bêta-lactamines"))).toEqual(["penicillins", "cephalosporins", "carbapenems"]);
    expect(ids(familiesOfAllergy("Sulfamides"))).toEqual(["sulfonamides"]);
    expect(ids(familiesOfAllergy("sulfa drugs"))).toEqual(["sulfonamides"]);
    expect(ids(familiesOfAllergy("AINS"))).toEqual(["nsaids"]);
    expect(ids(familiesOfAllergy("Anti-inflammatoires non stéroïdiens"))).toEqual(["nsaids"]);
    expect(ids(familiesOfAllergy("Non-steroidal anti-inflammatory drugs"))).toEqual(["nsaids"]);
    expect(ids(familiesOfAllergy("Ibuprofène"))).toEqual(["nsaids"]);
    expect(ids(familiesOfAllergy("Codéine"))).toEqual(["opioids"]);
    expect(ids(familiesOfAllergy("Arachide"))).toEqual([]);
    expect(ids(familiesOfAllergy("Fruits de mer"))).toEqual([]);
  });

  it("warns for the same family and for families with known cross-reactions", () => {
    expect(sameDrugFamily("Amoxicilline 500 mg", "Pénicilline")).toBe(true);
    expect(sameDrugFamily("Ceftriaxone", "Pénicilline")).toBe(true);
    expect(sameDrugFamily("Diclofénac", "Aspirine")).toBe(true);
    expect(sameDrugFamily("Cotrimoxazole", "Sulfamides")).toBe(true);
    expect(sameDrugFamily("Azithromycine", "Pénicilline")).toBe(false);
    expect(sameDrugFamily("Paracétamol", "AINS")).toBe(false);
    expect(sameDrugFamily("Ciprofloxacine", "Sulfamides")).toBe(false);
  });

  it("is used by the prescription warning, next to the name match", () => {
    expect(allergyMatches("Amoxicilline 500 mg", ["Pénicilline", "Arachide"])).toEqual(["Pénicilline"]);
    expect(allergyMatches("Ibuprofène 400 mg", ["AINS", "Lactose"])).toEqual(["AINS"]);
    expect(allergyMatches("Paracétamol 1 g", ["Pénicilline", "AINS"])).toEqual([]);
  });
});
