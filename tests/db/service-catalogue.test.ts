import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

interface Service { id: string; name: string; code: string | null; category: string; archived: boolean; row_version: number;
  amount_minor: number | null; currency: string | null; price_set_by: string | null }
const create = (user: string, org: string, name: string, amount: number, code: string | null = null, category = "consultation",
  idem = key()) =>
  asUser<{ r: Service }>(user, "select public.create_service($1, $2, $3, $4, $5, $6) as r", [org, name, code, category, amount, idem])
    .then((x) => x.rows[0]!.r);
const update = (user: string, org: string, s: Service, patch: Partial<{ name: string; code: string | null; category: string; archived: boolean }>) =>
  asUser<{ r: Service }>(user, "select public.update_service($1, $2, $3, $4, $5, $6, $7, $8) as r",
    [org, s.id, s.row_version, patch.name ?? s.name, patch.code === undefined ? s.code : patch.code, patch.category ?? s.category,
     patch.archived ?? s.archived, key()]).then((x) => x.rows[0]!.r);
const setPrice = (user: string, org: string, s: Service, amount: number, idem = key()) =>
  asUser<{ r: Service }>(user, "select public.set_service_price($1, $2, $3, $4, $5) as r", [org, s.id, s.row_version, amount, idem])
    .then((x) => x.rows[0]!.r);
const list = (user: string, org: string, archived = false) =>
  asUser<{ r: Service[] }>(user, "select public.list_services($1, $2) as r", [org, archived]).then((x) => x.rows[0]!.r);
const history = (user: string, org: string, s: Service) =>
  asUser<{ r: { amount_minor: number; set_by: string }[] }>(user, "select public.list_service_prices($1, $2) as r", [org, s.id])
    .then((x) => x.rows[0]!.r);

async function clinic(label: string) {
  const c = await createClinic(label);
  const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Ada Admin");
  const cashier = await addStaff(c.owner, c.org, ["cashier"], "Carl Cashier");
  const reception = await addStaff(c.owner, c.org, ["receptionist"], "Aline Reception");
  const doctor = await addStaff(c.owner, c.org, ["doctor"], "Dr Daniel");
  return { ...c, admin, cashier, reception, doctor };
}

describe("service catalogue (04.01)", () => {
  it("an owner or admin adds services with a price in the clinic's currency; everyone in the clinic sees them", async () => {
    const c = await clinic("Svc-Add");
    const s = await create(c.owner, c.org, "  Consultation   générale ", 5000, " cons-g ");
    expect(s).toMatchObject({ name: "Consultation générale", code: "CONS-G", category: "consultation", archived: false,
      amount_minor: 5000, currency: "XAF", price_set_by: "Owner Svc-Add" });
    await create(c.admin.user, c.org, "Pansement simple", 1500, null, "nursing");
    for (const who of [c.cashier.user, c.reception.user, c.doctor.user]) {
      expect((await list(who, c.org)).map((x) => x.name)).toEqual(["Consultation générale", "Pansement simple"]);
    }
    const audit = await asSuperuser<{ summary: Record<string, unknown> }>(
      "select summary from audit_events where entity_id = $1 and action = 'service.create'", [s.id]);
    expect(audit.rows[0]!.summary).toMatchObject({ amount_minor: 5000, currency: "XAF" });
  });

  it("refuses staff without the permission, and other clinics", async () => {
    const c = await clinic("Svc-Perm");
    for (const who of [c.cashier.user, c.reception.user, c.doctor.user]) {
      await expect(create(who, c.org, "Injection", 1000)).rejects.toThrow("PERMISSION_DENIED");
    }
    const s = await create(c.owner, c.org, "Injection", 1000);
    await expect(setPrice(c.cashier.user, c.org, s, 2000)).rejects.toThrow("PERMISSION_DENIED");
    await expect(update(c.doctor.user, c.org, s, { name: "Piqûre" })).rejects.toThrow("PERMISSION_DENIED");
    const b = await clinic("Svc-Perm-B");
    await expect(list(b.owner, c.org)).rejects.toThrow("PERMISSION_DENIED");
    await expect(setPrice(b.owner, b.org, s, 2000)).rejects.toThrow("NOT_FOUND");
    expect(await list(b.owner, b.org)).toEqual([]);
    // The tables only show the reader's own clinic, and cannot be written directly.
    const seen = await asUser(b.owner, "select * from public.services where organization_id = $1", [c.org]);
    expect(seen.rows).toEqual([]);
    await expect(asUser(c.owner, "insert into public.services (organization_id, name, category) values ($1, 'X-ray', 'imaging')", [c.org]))
      .rejects.toThrow("permission denied");
    await expect(asUser(c.owner, "update public.service_prices set amount_minor = 1")).rejects.toThrow("permission denied");
  });

  it("checks names, codes, categories and amounts", async () => {
    const c = await clinic("Svc-Check");
    await create(c.owner, c.org, "Consultation", 5000, "CONS");
    await expect(create(c.owner, c.org, "consultation", 5000)).rejects.toThrow("NAME_TAKEN");
    await expect(create(c.owner, c.org, "Autre", 5000, "cons")).rejects.toThrow("SERVICE_CODE_TAKEN");
    await expect(create(c.owner, c.org, "Autre", 5000, "A B/C")).rejects.toThrow("INVALID_CODE");
    await expect(create(c.owner, c.org, "X", 5000)).rejects.toThrow("INVALID_NAME");
    await expect(create(c.owner, c.org, "Autre", 5000, null, "surgery")).rejects.toThrow("INVALID_SERVICE_CATEGORY");
    await expect(create(c.owner, c.org, "Autre", -1)).rejects.toThrow("INVALID_AMOUNT");
    await expect(create(c.owner, c.org, "Gratuit", 0)).resolves.toMatchObject({ amount_minor: 0 });
  });

  it("archiving hides a service and frees its name; restoring checks the name again", async () => {
    const c = await clinic("Svc-Archive");
    const s = await create(c.owner, c.org, "Échographie", 15000, "ECHO", "imaging");
    const archived = await update(c.owner, c.org, s, { archived: true });
    expect(await list(c.cashier.user, c.org)).toEqual([]);
    expect((await list(c.owner, c.org, true)).map((x) => x.archived)).toEqual([true]);
    await expect(setPrice(c.owner, c.org, archived, 20000)).rejects.toThrow("SERVICE_ARCHIVED");
    const again = await create(c.owner, c.org, "Échographie", 18000, "ECHO", "imaging");
    expect(again.amount_minor).toBe(18000);
    await expect(update(c.owner, c.org, archived, { archived: false })).rejects.toThrow("NAME_TAKEN");
    await expect(update(c.owner, c.org, archived, { archived: false, name: "Échographie pelvienne", code: "ECHO-P" }))
      .resolves.toMatchObject({ archived: false, name: "Échographie pelvienne" });
  });

  it("a stale version is refused; a retry with the same key gives the same answer", async () => {
    const c = await clinic("Svc-Version");
    const idem = key();
    const s = await create(c.owner, c.org, "Injection", 1000, null, "nursing", idem);
    expect((await create(c.owner, c.org, "Injection", 1000, null, "nursing", idem)).id).toBe(s.id);
    const renamed = await update(c.admin.user, c.org, s, { name: "Injection IM" });
    expect(renamed.row_version).toBe(2);
    await expect(update(c.owner, c.org, s, { name: "Injection IV" })).rejects.toThrow("CONFLICT");
    await expect(setPrice(c.owner, c.org, s, 1200)).rejects.toThrow("CONFLICT");
  });
});

describe("service prices (04.02)", () => {
  it("a new price applies from now on; the history keeps every price and who set it", async () => {
    const c = await clinic("Price-History");
    const s = await create(c.owner, c.org, "Consultation", 5000);
    const changed = await setPrice(c.admin.user, c.org, s, 6000);
    expect(changed).toMatchObject({ amount_minor: 6000, price_set_by: "Ada Admin", row_version: 2 });
    // The same price again changes nothing.
    expect((await setPrice(c.admin.user, c.org, changed, 6000)).row_version).toBe(2);
    expect((await history(c.reception.user, c.org, s)).map((h) => [h.amount_minor, h.set_by]))
      .toEqual([[6000, "Ada Admin"], [5000, "Owner Price-History"]]);
    const audit = await asSuperuser<{ summary: Record<string, unknown> }>(
      "select summary from audit_events where entity_id = $1 and action = 'service.price_change'", [s.id]);
    expect(audit.rows.map((a) => a.summary)).toEqual([expect.objectContaining({ from_minor: 5000, to_minor: 6000 })]);
    // Prices cannot be rewritten, even by the database owner's app role.
    await expect(asSuperuser("update service_prices set amount_minor = 1 where service_id = $1", [s.id])).rejects.toThrow("APPEND_ONLY");
  });

  it("once a price exists, the clinic's currency can no longer change", async () => {
    const c = await clinic("Price-Currency");
    const version = async () => (await asSuperuser<{ v: number }>("select row_version as v from organizations where id = $1", [c.org])).rows[0]!.v;
    await asUser(c.owner, "select public.update_clinic_profile($1, $2, $3, $4, $5, $6)",
      [c.org, await version(), "Clinique Price-Currency", "fr-CM", "XOF", key()]);
    await create(c.owner, c.org, "Consultation", 5000);
    expect((await list(c.owner, c.org))[0]!.currency).toBe("XOF");
    await expect(asUser(c.owner, "select public.update_clinic_profile($1, $2, $3, $4, $5, $6)",
      [c.org, await version(), "Clinique Price-Currency", "fr-CM", "XAF", key()])).rejects.toThrow("CURRENCY_LOCKED");
    // Other settings still save.
    await expect(asUser(c.owner, "select public.update_clinic_profile($1, $2, $3, $4, $5, $6)",
      [c.org, await version(), "Clinique Renommée", "fr-CM", "XOF", key()])).resolves.toBeTruthy();
  });
});
