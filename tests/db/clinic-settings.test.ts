import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, key, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

const orgRow = async (org: string) =>
  (await asSuperuser<{ name: string; default_locale: string; default_currency: string; logo_path: string | null; row_version: number }>(
    "select name, default_locale, default_currency, logo_path, row_version from organizations where id = $1", [org])).rows[0]!;

const facilityRow = async (facility: string) =>
  (await asSuperuser<{ name: string; code: string; timezone: string; address: string | null; phone: string | null; email: string | null; row_version: number }>(
    "select name, code, timezone, address, phone, email, row_version from facilities where id = $1", [facility])).rows[0]!;

const updateProfile = (user: string, org: string, version: number, name: string, locale = "fr-CM", currency = "XAF") =>
  asUser<{ r: { row_version: number } }>(user, "select public.update_clinic_profile($1, $2, $3, $4, $5, $6) as r",
    [org, version, name, locale, currency, key()]);

interface FacilityInput { name: string; code: string; timezone: string; address?: string | null; phone?: string | null; email?: string | null }
const updateFacility = (user: string, org: string, facility: string, version: number, f: FacilityInput) =>
  asUser<{ r: { row_version: number } }>(user, "select public.update_facility($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) as r",
    [org, facility, version, f.name, f.code, f.timezone, f.address ?? null, f.phone ?? null, f.email ?? null, key()]);

const audits = async (org: string, action: string) =>
  (await asSuperuser<{ summary: Record<string, unknown> }>(
    "select summary from audit_events where organization_id = $1 and action = $2 order by seq", [org, action])).rows;

const uploadLogo = (user: string, org: string, file: string, mimetype = "image/png", size = 20_000) =>
  asUser(user, "insert into storage.objects (bucket_id, name, owner, metadata) values ('clinic-files', $1, auth.uid(), $2)",
    [`org/${org}/branding/${file}`, { mimetype, size }]);

describe("clinic profile, language and currency (01.03, 01.10)", () => {
  it("an owner changes name, language and currency; the change is audited with before and after", async () => {
    const a = await createClinic("Set-A");
    const before = await orgRow(a.org);
    const { rows } = await updateProfile(a.owner, a.org, before.row_version, "  Clinique Espoir Plus ", "en-CM", "XOF");
    const after = await orgRow(a.org);
    expect(after).toMatchObject({ name: "Clinique Espoir Plus", default_locale: "en-CM", default_currency: "XOF" });
    expect(rows[0]!.r.row_version).toBe(before.row_version + 1);
    const [event] = await audits(a.org, "organization.update");
    expect(event!.summary).toEqual({ changes: {
      name: { from: "Clinique Set-A", to: "Clinique Espoir Plus" },
      default_locale: { from: "fr-CM", to: "en-CM" },
      default_currency: { from: "XAF", to: "XOF" },
    } });
  });

  it("a clinic admin may change settings; other roles and other clinics may not", async () => {
    const a = await createClinic("Set-Roles");
    const b = await createClinic("Set-Other");
    const admin = await addStaff(a.owner, a.org, ["clinic_admin"]);
    const cashier = await addStaff(a.owner, a.org, ["cashier", "doctor"]);
    const v = (await orgRow(a.org)).row_version;
    await updateProfile(admin.user, a.org, v, "By the admin");
    const v2 = (await orgRow(a.org)).row_version;
    await expect(updateProfile(cashier.user, a.org, v2, "By the cashier")).rejects.toThrow("PERMISSION_DENIED");
    await expect(updateProfile(b.owner, a.org, v2, "By another clinic")).rejects.toThrow("PERMISSION_DENIED");
    await expect(updateProfile(null as unknown as string, a.org, v2, "Anonymous")).rejects.toThrow();
    expect((await orgRow(a.org)).name).toBe("By the admin");
  });

  it("a save based on an old version is refused instead of overwriting someone else's change", async () => {
    const a = await createClinic("Set-Conflict");
    const v = (await orgRow(a.org)).row_version;
    await updateProfile(a.owner, a.org, v, "First save");
    await expect(updateProfile(a.owner, a.org, v, "Second save from an old screen")).rejects.toThrow("CONFLICT");
    expect((await orgRow(a.org)).name).toBe("First save");
  });

  it("saving without changes does not create an audit event", async () => {
    const a = await createClinic("Set-Same");
    const row = await orgRow(a.org);
    const { rows } = await updateProfile(a.owner, a.org, row.row_version, row.name, row.default_locale, row.default_currency);
    expect(rows[0]!.r.row_version).toBe(row.row_version);
    expect(await audits(a.org, "organization.update")).toHaveLength(0);
  });

  it("refuses unsupported values", async () => {
    const a = await createClinic("Set-Bad");
    const v = (await orgRow(a.org)).row_version;
    await expect(updateProfile(a.owner, a.org, v, "X")).rejects.toThrow("INVALID_NAME");
    await expect(updateProfile(a.owner, a.org, v, "Fine name", "de-DE")).rejects.toThrow("INVALID_LOCALE");
    await expect(updateProfile(a.owner, a.org, v, "Fine name", "fr-CM", "BTC")).rejects.toThrow("INVALID_CURRENCY");
  });

  it("nobody can change organizations directly, bypassing the commands", async () => {
    const a = await createClinic("Set-Direct");
    await expect(asUser(a.owner, "update organizations set name = 'Hacked' where id = $1", [a.org])).rejects.toThrow();
    const { rowCount } = await asUser(a.owner, "update facilities set code = 'ZZ' where id = $1 returning id", [a.facility])
      .catch(() => ({ rowCount: 0 }));
    expect(rowCount).toBe(0);
    expect((await facilityRow(a.facility)).code).not.toBe("ZZ");
  });
});

describe("site details (01.03)", () => {
  it("an owner updates name, code, timezone and contact details; audited; cleaned up", async () => {
    const a = await createClinic("Site-A");
    const v = (await facilityRow(a.facility)).row_version;
    await updateFacility(a.owner, a.org, a.facility, v, {
      name: "Site Bonapriso", code: "bon1", timezone: "Africa/Lagos",
      address: "  Rue 1.234, Bonapriso, Douala ", phone: "+237 6 99 00 00 00", email: "Accueil@Example.TEST",
    });
    expect(await facilityRow(a.facility)).toMatchObject({
      name: "Site Bonapriso", code: "BON1", timezone: "Africa/Lagos",
      address: "Rue 1.234, Bonapriso, Douala", phone: "+237 6 99 00 00 00", email: "accueil@example.test",
    });
    const [event] = await audits(a.org, "facility.update");
    expect(event!.summary).toMatchObject({ changes: { code: { from: "SITE", to: "BON1" } } });
  });

  it("empty contact fields are stored as empty, not as blank text", async () => {
    const a = await createClinic("Site-Empty");
    const v = (await facilityRow(a.facility)).row_version;
    await updateFacility(a.owner, a.org, a.facility, v, { name: "Site", code: "SE", timezone: "Africa/Douala", address: "  ", phone: "", email: " " });
    expect(await facilityRow(a.facility)).toMatchObject({ address: null, phone: null, email: null });
  });

  it("refuses invalid values and a code already used by another site of the clinic", async () => {
    const a = await createClinic("Site-Bad");
    const second = (await asSuperuser<{ id: string }>(
      "insert into facilities (organization_id, name, code) values ($1, 'Annexe', 'ANX') returning id", [a.org])).rows[0]!.id;
    const v = (await facilityRow(a.facility)).row_version;
    const base = { name: "Main", code: "MAIN", timezone: "Africa/Douala" };
    await expect(updateFacility(a.owner, a.org, a.facility, v, { ...base, code: "ANX" })).rejects.toThrow("CODE_TAKEN");
    await expect(updateFacility(a.owner, a.org, a.facility, v, { ...base, code: "TOO-LONG" })).rejects.toThrow("INVALID_FACILITY_CODE");
    await expect(updateFacility(a.owner, a.org, a.facility, v, { ...base, timezone: "Mars/Olympus" })).rejects.toThrow("INVALID_TIMEZONE");
    await expect(updateFacility(a.owner, a.org, a.facility, v, { ...base, phone: "call me" })).rejects.toThrow("INVALID_PHONE");
    await expect(updateFacility(a.owner, a.org, a.facility, v, { ...base, email: "nope" })).rejects.toThrow("INVALID_EMAIL");
    expect(second).toBeTruthy();
  });

  it("two clinics may use the same code; a site of another clinic cannot be changed", async () => {
    const a = await createClinic("Site-Iso-A");
    const b = await createClinic("Site-Iso-B");
    const vb = (await facilityRow(b.facility)).row_version;
    await updateFacility(b.owner, b.org, b.facility, vb, { name: "Site B", code: (await facilityRow(a.facility)).code, timezone: "Africa/Douala" });
    const va = (await facilityRow(a.facility)).row_version;
    // Clinic B's owner, passing clinic A's ids, or mixing their own org with A's site.
    await expect(updateFacility(b.owner, a.org, a.facility, va, { name: "Taken over", code: "TK", timezone: "Africa/Douala" })).rejects.toThrow("PERMISSION_DENIED");
    await expect(updateFacility(b.owner, b.org, a.facility, va, { name: "Taken over", code: "TK", timezone: "Africa/Douala" })).rejects.toThrow("NOT_FOUND");
    expect((await facilityRow(a.facility)).name).not.toBe("Taken over");
  });

  it("an old version is refused", async () => {
    const a = await createClinic("Site-Conflict");
    const v = (await facilityRow(a.facility)).row_version;
    await updateFacility(a.owner, a.org, a.facility, v, { name: "One", code: "ONE", timezone: "Africa/Douala" });
    await expect(updateFacility(a.owner, a.org, a.facility, v, { name: "Two", code: "TWO", timezone: "Africa/Douala" })).rejects.toThrow("CONFLICT");
  });
});

describe("clinic logo (01.03)", () => {
  it("a settings manager uploads a logo to their clinic's folder and sets it; staff can see it", async () => {
    const a = await createClinic("Logo-A");
    const nurse = await addStaff(a.owner, a.org, ["nurse"]);
    await uploadLogo(a.owner, a.org, "logo-1.png");
    await asUser(a.owner, "select public.set_clinic_logo($1, $2, $3)", [a.org, `org/${a.org}/branding/logo-1.png`, key()]);
    expect((await orgRow(a.org)).logo_path).toBe(`org/${a.org}/branding/logo-1.png`);
    const seen = await asUser(nurse.user, "select name from storage.objects where bucket_id = 'clinic-files'");
    expect(seen.rows).toEqual([{ name: `org/${a.org}/branding/logo-1.png` }]);
    expect(await audits(a.org, "organization.logo_change")).toHaveLength(1);
  });

  it("staff without the permission cannot upload; another clinic cannot upload or see", async () => {
    const a = await createClinic("Logo-Perm");
    const b = await createClinic("Logo-Perm-B");
    const nurse = await addStaff(a.owner, a.org, ["nurse"]);
    await expect(uploadLogo(nurse.user, a.org, "nurse.png")).rejects.toThrow(/row-level security/);
    await expect(uploadLogo(b.owner, a.org, "intruder.png")).rejects.toThrow(/row-level security/);
    await uploadLogo(a.owner, a.org, "real.png");
    const seen = await asUser(b.owner, "select name from storage.objects where name like $1", [`org/${a.org}/%`]);
    expect(seen.rows).toHaveLength(0);
    // Only the branding folder is opened by this feature.
    await expect(asUser(a.owner,
      "insert into storage.objects (bucket_id, name, metadata) values ('clinic-files', $1, '{}')", [`org/${a.org}/patients/x.pdf`]))
      .rejects.toThrow(/row-level security/);
  });

  it("refuses a logo that is missing, too big, not an image, or in another clinic's folder", async () => {
    const a = await createClinic("Logo-Bad");
    const b = await createClinic("Logo-Bad-B");
    const setLogo = (path: string) => asUser(a.owner, "select public.set_clinic_logo($1, $2, $3)", [a.org, path, key()]);
    await expect(setLogo(`org/${a.org}/branding/never-uploaded.png`)).rejects.toThrow("INVALID_LOGO");
    await uploadLogo(a.owner, a.org, "huge.png", "image/png", 5_000_000);
    await expect(setLogo(`org/${a.org}/branding/huge.png`)).rejects.toThrow("INVALID_LOGO");
    await uploadLogo(a.owner, a.org, "doc.pdf", "application/pdf");
    await expect(setLogo(`org/${a.org}/branding/doc.pdf`)).rejects.toThrow("INVALID_LOGO");
    await uploadLogo(b.owner, b.org, "b.png");
    await expect(setLogo(`org/${b.org}/branding/b.png`)).rejects.toThrow("INVALID_LOGO");
  });

  it("the logo can be removed", async () => {
    const a = await createClinic("Logo-Remove");
    await uploadLogo(a.owner, a.org, "l.webp", "image/webp");
    await asUser(a.owner, "select public.set_clinic_logo($1, $2, $3)", [a.org, `org/${a.org}/branding/l.webp`, key()]);
    const { rows } = await asUser<{ r: { previous_logo_path: string } }>(a.owner,
      "select public.set_clinic_logo($1, null, $2) as r", [a.org, key()]);
    expect(rows[0]!.r.previous_logo_path).toBe(`org/${a.org}/branding/l.webp`);
    expect((await orgRow(a.org)).logo_path).toBeNull();
    await asUser(a.owner, "delete from storage.objects where name = $1", [`org/${a.org}/branding/l.webp`]);
  });
});
