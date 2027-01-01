import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Synthetic people only.
interface P { family: string; given: string; sex?: string; dob?: string | null; age?: number | null; phone?: string | null; ids?: { type: string; value: string }[] }
const register = (user: string, org: string, facility: string, p: P) =>
  asUser<{ r: { patient_id: string; patient_number: string } }>(user,
    "select public.register_patient($1, $2, $3, $4, $5, $6, $7, $8, null, null, null, null, null, $9, $10) as r",
    [org, facility, p.family, p.given, p.sex ?? "female", p.dob ?? null, p.age ?? null, p.phone ?? null,
     JSON.stringify(p.ids ?? []), key()]).then((r) => r.rows[0]!.r);

interface Filters { q?: string | null; sex?: string | null; facility?: string | null; ageMin?: number | null; ageMax?: number | null;
  sort?: string; limit?: number; offset?: number }
interface Row { patient_number: string; family_name: string; match: string | null; total_count: string }
const search = (user: string, org: string, f: Filters = {}) =>
  asUser<Row>(user, "select * from public.search_patients($1, $2, $3, $4, $5, $6, $7, $8, $9)",
    [org, f.q ?? null, f.sex ?? null, f.facility ?? null, f.ageMin ?? null, f.ageMax ?? null, f.sort ?? "recent",
     f.limit ?? 25, f.offset ?? 0]).then((r) => r.rows);
const names = (rows: Row[]) => rows.map((r) => r.family_name);

async function clinicWithPatients(label: string) {
  const c = await createClinic(label);
  const reception = (await addStaff(c.owner, c.org, ["receptionist"], `Reception ${label}`)).user;
  const year = new Date().getFullYear();
  await register(reception, c.org, c.facility, { family: "Ngo Bilong", given: "Hélène", dob: `${year - 34}-01-01`, phone: "+237699000001",
    ids: [{ type: "national_id", value: "CM-1234-567" }] });
  await register(reception, c.org, c.facility, { family: "Testo", given: "Paul Éric", sex: "male", age: 8, phone: "+237677112233" });
  // Over 60 on any day of the year.
  await register(reception, c.org, c.facility, { family: "Mbarga", given: "Hélène", dob: `${year - 62}-06-01` });
  await register(reception, c.org, c.facility, { family: "Zang", given: "Aline", sex: "female" });
  const code = (await asSuperuser<{ code: string }>("select code from facilities where id = $1", [c.facility])).rows[0]!.code;
  return { ...c, reception, code };
}

describe("patient directory and search (02.03, 02.04)", () => {
  it("lists every patient, newest first, with the total; pages with limit and offset", async () => {
    const c = await clinicWithPatients("Srch-List");
    const all = await search(c.reception, c.org);
    expect(names(all)).toEqual(["Zang", "Mbarga", "Testo", "Ngo Bilong"]);
    expect(all[0]!.total_count).toBe("4");
    const page2 = await search(c.reception, c.org, { limit: 3, offset: 3 });
    expect(names(page2)).toEqual(["Ngo Bilong"]);
    expect(page2[0]!.total_count).toBe("4");
    expect(names(await search(c.reception, c.org, { sort: "name" }))).toEqual(["Mbarga", "Ngo Bilong", "Testo", "Zang"]);
  });

  it("finds by name in any order, ignoring accents and case", async () => {
    const c = await clinicWithPatients("Srch-Name");
    expect(names(await search(c.reception, c.org, { q: "helene" }))).toEqual(["Mbarga", "Ngo Bilong"]);
    expect(names(await search(c.reception, c.org, { q: "HÉLÈNE bilong" }))).toEqual(["Ngo Bilong"]);
    expect(names(await search(c.reception, c.org, { q: "eric testo", sort: "name" }))).toEqual(["Testo"]);
    expect(names(await search(c.reception, c.org, { q: "bilo" }))).toEqual(["Ngo Bilong"]);
    expect(await search(c.reception, c.org, { q: "nobody" })).toEqual([]);
    // LIKE wildcards are plain characters.
    expect(await search(c.reception, c.org, { q: "%" })).toEqual([]);
    expect(await search(c.reception, c.org, { q: "_" })).toEqual([]);
  });

  it("finds by patient number, short number, phone and document", async () => {
    const c = await clinicWithPatients("Srch-Ids");
    const byNumber = await search(c.reception, c.org, { q: `${c.code.toLowerCase()}-000003` });
    expect(byNumber.map((r) => [r.family_name, r.match])).toEqual([["Mbarga", "number"]]);
    expect(names(await search(c.reception, c.org, { q: "2" }))).toEqual(["Testo"]);
    expect(names(await search(c.reception, c.org, { q: "000002" }))).toEqual(["Testo"]);
    expect(names(await search(c.reception, c.org, { q: `${c.code.toLowerCase()}-3` }))).toEqual(["Mbarga"]);
    const byPhone = await search(c.reception, c.org, { q: "677 11 22 33" });
    expect(byPhone.map((r) => [r.family_name, r.match])).toEqual([["Testo", "phone"]]);
    expect(names(await search(c.reception, c.org, { q: "+237 699 000 001" }))).toEqual(["Ngo Bilong"]);
    const byDocument = await search(c.reception, c.org, { q: "cm 1234.567" });
    expect(byDocument.map((r) => [r.family_name, r.match])).toEqual([["Ngo Bilong", "document"]]);
  });

  it("filters by sex, age range and site", async () => {
    const c = await clinicWithPatients("Srch-Filter");
    expect(names(await search(c.reception, c.org, { sex: "male" }))).toEqual(["Testo"]);
    expect(names(await search(c.reception, c.org, { ageMax: 17 }))).toEqual(["Testo"]);
    expect(names(await search(c.reception, c.org, { ageMin: 18, ageMax: 60 }))).toEqual(["Ngo Bilong"]);
    expect(names(await search(c.reception, c.org, { ageMin: 60 }))).toEqual(["Mbarga"]);
    expect(names(await search(c.reception, c.org, { q: "helene", ageMin: 60 }))).toEqual(["Mbarga"]);
    // A second site (sites are created by the platform team for now, so directly here).
    const site2 = (await asSuperuser<{ id: string }>(
      "insert into facilities (organization_id, name, code) values ($1, 'Site Deux', 'DEU') returning id", [c.org])).rows[0]!.id;
    await register(c.reception, c.org, site2, { family: "Ondoa", given: "Jean" });
    expect(names(await search(c.reception, c.org, { facility: site2 }))).toEqual(["Ondoa"]);
    expect(names(await search(c.reception, c.org, { facility: c.facility }))).not.toContain("Ondoa");
  });

  it("refuses invalid filters", async () => {
    const c = await clinicWithPatients("Srch-Invalid");
    for (const f of [{ sex: "x" }, { ageMin: 10, ageMax: 5 }, { ageMin: -1 }, { sort: "random" }, { limit: 0 }, { limit: 500 },
      { offset: -1 }, { q: "a".repeat(101) }] as Filters[]) {
      await expect(search(c.reception, c.org, f)).rejects.toThrow("INVALID_REQUEST");
    }
  });

  it("only roles with patient.read can search; other clinics see nothing", async () => {
    const c = await clinicWithPatients("Srch-Perm");
    const other = await clinicWithPatients("Srch-Other");
    for (const role of ["owner", "cashier", "nurse", "doctor", "clinic_admin"]) {
      const user = role === "owner" ? c.owner : (await addStaff(c.owner, c.org, [role], role)).user;
      expect(await search(user, c.org)).toHaveLength(4);
    }
    for (const role of ["lab_technician", "inventory_officer"]) {
      const user = (await addStaff(c.owner, c.org, [role], role)).user;
      await expect(search(user, c.org)).rejects.toThrow("PERMISSION_DENIED");
    }
    await expect(search(other.reception, c.org)).rejects.toThrow("PERMISSION_DENIED");
    await expect(search(other.reception, c.org, { q: "helene" })).rejects.toThrow("PERMISSION_DENIED");
    expect(names(await search(other.reception, other.org, { q: "helene" }))).toEqual(["Mbarga", "Ngo Bilong"]);
    await expect(asUser(null, "select * from public.search_patients($1)", [c.org])).rejects.toThrow(/permission denied/);
  });

  it("merged records are left out", async () => {
    const c = await clinicWithPatients("Srch-Merged");
    await asSuperuser("update patients set status = 'merged' where organization_id = $1 and family_name = 'Zang'", [c.org]);
    expect(names(await search(c.reception, c.org))).not.toContain("Zang");
  });
});
