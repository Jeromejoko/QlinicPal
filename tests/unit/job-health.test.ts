import { describe, expect, it } from "vitest";
import { jobHealthIssue, jobProblems, type JobHealth } from "../../scripts/job-health.mjs";

/* TD-277: the daily error check reports database jobs that fail, are late or lack their Vault secrets. */
const ok = (name: string) => ({ name, scheduled: true, active: true, runs: 48, failed: 0, last_success_at: "2026-12-24T06:07:01Z", late: false });
const healthy: JobHealth = { cron_available: true, jobs: [ok("close-old-visits"), ok("send-reminders")], secrets_missing: [],
  reminder_calls: { total: 144, failed: 0 } };

describe("job health issue", () => {
  it("says nothing when every job runs", () => {
    expect(jobProblems(healthy)).toEqual([]);
    expect(jobHealthIssue(healthy, "2026-12-24", "production")).toBe("");
  });

  it("reports failures, a late or paused job, a missing job, missing secrets and failed reminder calls", () => {
    const issue = jobHealthIssue({
      cron_available: true,
      jobs: [{ ...ok("close-old-visits"), failed: 3, late: true, last_success_at: "2026-12-23T21:37:02Z" }],
      secrets_missing: ["qlinicpal_service_role_key"], reminder_calls: { total: 10, failed: 4 } }, "2026-12-24", "production");
    expect(issue).toContain("On 2026-12-24, the database jobs (production) need attention:");
    expect(issue).toContain("`close-old-visits` failed **3** time(s) of 48 run(s) in the last 24 hours.");
    expect(issue).toContain("`close-old-visits` has not succeeded since 2026-12-23 21:37 UTC.");
    expect(issue).toContain("`send-reminders` is not scheduled.");
    expect(issue).toContain("Vault secret(s) missing or empty: `qlinicpal_service_role_key`.");
    expect(issue).toContain("**4** of 10 call(s) to the send-reminders server function failed");
    expect(jobProblems({ ...healthy, jobs: [{ ...ok("close-old-visits"), active: false, late: true }, ok("send-reminders")] }))
      .toEqual(["`close-old-visits` is paused."]);
  });

  it("says when Supabase Cron is off, and refuses an unexpected answer", () => {
    expect(jobProblems({ cron_available: false, jobs: [], secrets_missing: [], reminder_calls: null })[0]).toContain("not turned on");
    expect(() => jobProblems({} as JobHealth)).toThrow("unexpected answer");
  });
});
