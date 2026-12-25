import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// UAT batch 5 (docs/feature-specs/uat-batch5-patients-list.md): segment filters on the patient list, and the
// "Possible duplicate" tag. Synthetic people only; random phone numbers so reruns never clash.
const phone = () => `+2376${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
const day = (n: number) => asSuperuser<{ d: string }>(
  "select to_char((now() at time zone 'Africa/Douala')::date + $1::int, 'YYYY-MM-DD') as d", [n]).then((r) => r.rows[0]!.d);

async function clinic(label: string) {
  const c = await createClinic(label);
  const reception = (await addStaff(c.owner, c.org, ["receptionist"], `Reception ${label}`)).user;
  const register = async (family: string, o: { city?: string; phone?: string } = {}) => {
    const r = await asUser<{ r: { patient_id: string } }>(reception,
      "select public.register_patient($1, $2, $3, 'Synthia', 'female', null, 30, $4, null, null, null, null, null, '[]', $5) as r",
      [c.org, c.facility, family, o.phone ?? phone(), key()]);
    const id = r.rows[0]!.r.patient_id;
    if (o.city) await asSuperuser("update patients set city = $2 where id = $1", [id, o.city]);
    return id;
  };
  const visit = async (patient: string, daysAgo: number) => {
    const v = await asUser<{ r: { id: string } }>(reception,
      "select public.check_in_patient($1, $2, $3, 'consultation', 'normal', 'doctor', null, null, $4) as r",
      [c.org, c.facility, patient, key()]).then((x) => x.rows[0]!.r);
    await asSuperuser(`update visits set status = 'clinically_closed', outcome = 'home', ticket_date = $2::date,
      checked_in_at = $2::date + time '09:00' where id = $1`, [v.id, await day(-daysAgo)]);
  };
  return { ...c, reception, register, visit };
}

interface Row { patient_id: string; family_name: string; last_visit: string | null; total_count: string }
const list = (user: string, org: string, query: string | null, segment: object | null) =>
  asUser<Row>(user, "select patient_id, family_name, total_count, to_char(last_visit, 'YYYY-MM-DD') as last_visit from public.search_patients($1, $2, null, null, null, null, 'name', 25, 0, $3)",
    [org, query, segment === null ? null : JSON.stringify(segment)]).then((r) => r.rows);

describe("UAT-31: the segment filters narrow the patient list", () => {
  it("combines the search text with visits, town and last visit, and gives each patient's last visit", async () => {
    const c = await clinic("PL-Seg");
    const alpha = await c.register("Alpha", { city: "Douala" });
    await c.visit(alpha, 3);
    const bravo = await c.register("Bravo", { city: " douala " });
    await c.visit(bravo, 200);
    await c.register("Charlie", { city: "Yaoundé" });

    expect((await list(c.owner, c.org, null, null)).map((r) => r.family_name)).toEqual(["Alpha", "Bravo", "Charlie"]);
    const town = await list(c.owner, c.org, null, { town: "DOUALA" });
    expect(town.map((r) => r.family_name)).toEqual(["Alpha", "Bravo"]);
    expect(town[0]!.total_count).toBe("2");
    expect(town[0]!.last_visit).toBe(await day(-3));
    expect((await list(c.owner, c.org, "bravo", { town: "Douala" })).map((r) => r.family_name)).toEqual(["Bravo"]);
    expect((await list(c.owner, c.org, null, { last_visit_from: await day(-30) })).map((r) => r.family_name)).toEqual(["Alpha"]);
    expect((await list(c.owner, c.org, null, { visit: "seen", from: await day(-10), to: await day(0) })).map((r) => r.family_name))
      .toEqual(["Alpha"]);
    // No segment: as before, and no last visit given.
    expect((await list(c.reception, c.org, null, {})).every((r) => r.last_visit === null)).toBe(true);
    expect((await list(c.reception, c.org, "charlie", null)).map((r) => r.family_name)).toEqual(["Charlie"]);
  });

  it("refuses the segment filters to staff without the segments rights, and bad filters", async () => {
    const c = await clinic("PL-SegDeny");
    await c.register("Delta", { city: "Douala" });
    await expect(list(c.reception, c.org, null, { town: "Douala" })).rejects.toThrow("PERMISSION_DENIED");
    await expect(list(c.owner, c.org, null, { colour: "blue" })).rejects.toThrow("INVALID_REQUEST");
    await expect(list(c.owner, c.org, null, { visit: "seen" })).rejects.toThrow("INVALID_REQUEST");
    const other = await clinic("PL-SegOther");
    await expect(list(other.owner, c.org, null, { town: "Douala" })).rejects.toThrow("PERMISSION_DENIED");
  });
});

interface Dup { patient_id: string; other_id: string; reason: string }
const dups = (user: string, org: string, ids: string[]) =>
  asUser<Dup>(user, "select * from public.possible_duplicate_patients($1, $2::uuid[])", [org, ids]).then((r) => r.rows);

describe("UAT-26: the Possible duplicate tag", () => {
  it("tags both patients who share a phone, until they are marked as different people", async () => {
    const c = await clinic("PL-Dup");
    const shared = phone();
    const a = await c.register("Echo", { phone: shared });
    const b = await c.register("Foxtrot", { phone: shared });
    const alone = await c.register("Golf");
    const found = await dups(c.owner, c.org, [a, b, alone]);
    expect(found.map((d) => [d.patient_id, d.other_id, d.reason]).sort())
      .toEqual([[a, b, "phone"], [b, a, "phone"]].sort());

    await asUser(c.owner, "select public.dismiss_possible_duplicate($1, $2, $3)", [c.org, b, a]);
    expect(await dups(c.owner, c.org, [a, b, alone])).toEqual([]);
  });

  it("is for staff who may merge, in their own clinic, at most 100 patients at a time", async () => {
    const c = await clinic("PL-DupDeny");
    const shared = phone();
    const a = await c.register("Hotel", { phone: shared });
    await c.register("India", { phone: shared });
    await expect(dups(c.reception, c.org, [a])).rejects.toThrow("PERMISSION_DENIED");
    await expect(dups(c.owner, c.org, Array.from({ length: 101 }, () => a))).rejects.toThrow("INVALID_REQUEST");
    const other = await clinic("PL-DupOther");
    expect(await dups(other.owner, other.org, [a])).toEqual([]);
    await expect(dups(other.owner, c.org, [a])).rejects.toThrow("PERMISSION_DENIED");
  });
});
