import { afterAll, describe, expect, it } from "vitest";
import { addStaff, asSuperuser, asUser, createClinic, pool } from "./helpers";

afterAll(async () => {
  await pool.end();
});

// Group 23: PDF and Excel exports (09.14). Each export is checked and audited; the audit never holds figures.
const today = new Date().toISOString().slice(0, 10);
const daysAgo = (n: number) => new Date(Date.now() - n * 86400000).toISOString().slice(0, 10);
const record = (user: string, org: string, report: string, format = "xlsx", facility: string | null = null,
  from: string | null = daysAgo(7), to: string | null = today, rows = 12) =>
  asUser<{ r: { recorded: boolean } }>(user, "select public.record_report_export($1, $2, $3, $4, $5, $6, $7) as r",
    [org, facility, report, from, to, format, rows]).then((r) => r.rows[0]!.r);
const audits = (org: string) => asSuperuser<{ summary: Record<string, unknown>; actor_user_id: string }>(
  "select summary, actor_user_id from audit_events where organization_id = $1 and action = 'report.export' order by seq", [org])
  .then((r) => r.rows);

describe("report exports (09.14)", () => {
  it("audits the owner's exports with the report, format, period and lines", async () => {
    const c = await createClinic("Exp-Owner");
    expect(await record(c.owner, c.org, "revenue")).toEqual({ recorded: true });
    await record(c.owner, c.org, "volume", "pdf", c.facility, daysAgo(30), today, 31);
    await record(c.owner, c.org, "outstanding", "xlsx", null, null, null, 4);
    // Backlog task 21: the Patients and Money reports can be exported too.
    await record(c.owner, c.org, "patients", "xlsx", null, daysAgo(7), today, 5);
    await record(c.owner, c.org, "money", "pdf", null, daysAgo(7), today, 6);
    const rows = await audits(c.org);
    expect(rows.map((r) => r.summary)).toEqual([
      { report: "revenue", format: "xlsx", from: daysAgo(7), to: today, rows: 12 },
      { report: "volume", format: "pdf", from: daysAgo(30), to: today, rows: 31 },
      { report: "outstanding", format: "xlsx", from: null, to: null, rows: 4 },
      { report: "patients", format: "xlsx", from: daysAgo(7), to: today, rows: 5 },
      { report: "money", format: "pdf", from: daysAgo(7), to: today, rows: 6 },
    ]);
    expect(rows.every((r) => r.actor_user_id === c.owner)).toBe(true);
  });

  it("refuses those who may not export, reports they cannot read, and bad requests", async () => {
    const c = await createClinic("Exp-Refuse");
    const other = await createClinic("Exp-Refuse-Other");
    const lab = await addStaff(c.owner, c.org, ["lab_technician"], "Luc Labo");
    const admin = await addStaff(c.owner, c.org, ["clinic_admin"], "Amina Admin");
    // The lab may read the laboratory report but not export it.
    await expect(record(lab.user, c.org, "laboratory")).rejects.toThrow("PERMISSION_DENIED");
    await expect(record(admin.user, c.org, "volume")).rejects.toThrow("PERMISSION_DENIED");
    await expect(record(c.owner, other.org, "revenue")).rejects.toThrow("PERMISSION_DENIED");
    await expect(record(c.owner, c.org, "revenue", "xlsx", other.facility)).rejects.toThrow("NOT_FOUND");
    await expect(record(c.owner, c.org, "outstanding", "xlsx", other.facility, null, null)).rejects.toThrow("NOT_FOUND");
    await expect(record(c.owner, c.org, "revenue", "xlsx", null, today, daysAgo(3))).rejects.toThrow("INVALID_DATES");
    await expect(record(c.owner, c.org, "revenue", "csv")).rejects.toThrow("INVALID_REQUEST");
    await expect(record(c.owner, c.org, "segments")).rejects.toThrow("INVALID_REQUEST");
    await expect(record(c.owner, c.org, "revenue", "xlsx", null, daysAgo(7), today, -1)).rejects.toThrow("INVALID_REQUEST");
    await expect(asUser(null, "select public.record_report_export($1, null, 'revenue', current_date, current_date, 'pdf', 1)", [c.org]))
      .rejects.toThrow();
    expect(await audits(c.org)).toEqual([]);
  });
});
