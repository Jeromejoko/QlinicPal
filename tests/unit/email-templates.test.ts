import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { authConfig, differences, hasCustomSmtp, run } from "../../scripts/email-templates.mjs";

/* TD-007: the Supabase Auth email templates (supabase/templates/, docs/runbooks/email-templates.md). */
const dir = new URL("../../supabase/templates/", import.meta.url);
const subjects = JSON.parse(readFileSync(new URL("subjects.json", dir), "utf8")) as Record<string, { template: string; subject: string }>;
const read = (key: string) => readFileSync(new URL(`${key}.html`, dir), "utf8");

describe("auth email templates", () => {
  it("has the six Supabase templates, each with a subject in English then French", () => {
    expect(Object.keys(subjects).sort()).toEqual(["confirmation", "email_change", "invite", "magic_link", "reauthentication", "recovery"]);
    for (const { subject } of Object.values(subjects)) {
      expect(subject).toMatch(/^[^/]+ \/ [^/]+$/);
    }
  });

  it.each(Object.keys(subjects))("%s: English first, a divider, then French", (key) => {
    const html = read(key);
    const en = html.indexOf('<div lang="en">');
    const fr = html.indexOf('<div lang="fr">');
    expect(en).toBeGreaterThan(0);
    expect(fr).toBeGreaterThan(en);
    expect(html.slice(en, fr)).toContain("<hr");
    expect(html).toContain("Version française ci-dessous.");
  });

  it.each(Object.keys(subjects))("%s: uses the link or the code Supabase gives, in both languages", (key) => {
    const html = read(key);
    const [en, fr] = html.split('<div lang="fr">');
    const needed = key === "reauthentication" ? "{{ .Token }}" : "{{ .ConfirmationURL }}";
    expect(en).toContain(needed);
    expect(fr).toContain(needed);
    if (key === "email_change") expect(html).toContain("{{ .NewEmail }}");
  });

  it.each(Object.keys(subjects))("%s: no image, script or link to another site (they are blocked or look like phishing)", (key) => {
    const html = read(key);
    expect(html).not.toMatch(/<img|<script|<link|<style|https?:\/\//i);
    for (const href of html.matchAll(/href="([^"]*)"/g)) expect(href[1]).toBe("{{ .ConfirmationURL }}");
    // Go template blocks are balanced.
    expect((html.match(/\{\{ if /g) ?? []).length).toBe((html.match(/\{\{ end \}\}/g) ?? []).length);
  });
});

describe("putting the templates into Supabase (TD-183)", () => {
  const fake = (current: Record<string, string>) => {
    const calls: { method: string; url: string; body?: Record<string, string> }[] = [];
    const fetchImpl = (async (url: string, init: { method: string; body?: string }) => {
      calls.push({ method: init.method, url, body: init.body ? JSON.parse(init.body) : undefined });
      return new Response(JSON.stringify(init.method === "GET" ? current : {}), { status: 200 });
    }) as unknown as typeof fetch;
    return { calls, fetchImpl };
  };

  it("sends the twelve fields the Management API expects", () => {
    const config = authConfig();
    expect(Object.keys(config)).toHaveLength(12);
    expect(config.mailer_subjects_invite).toBe("Invitation to QlinicPal / Invitation à QlinicPal");
    expect(config.mailer_templates_reauthentication_content).toContain("{{ .Token }}");
  });

  it("skips the update on a project without custom SMTP, where Supabase refuses it (TD-187)", async () => {
    const noSmtp = fake({ ...authConfig(), mailer_subjects_invite: "old", smtp_host: "" });
    expect(await run("push", { ref: "abc", token: "t", fetchImpl: noSmtp.fetchImpl })).toEqual({ skipped: true, differ: ["invite"] });
    expect(noSmtp.calls.map((c) => c.method)).toEqual(["GET"]);
    expect(hasCustomSmtp({})).toBe(false);
    expect(hasCustomSmtp({ smtp_host: "  " })).toBe(false);
    expect(hasCustomSmtp({ smtp_host: "smtp.resend.com" })).toBe(true);
  });

  it("updates only when the project differs, and check never changes anything", async () => {
    const stale = fake({ ...authConfig(), mailer_subjects_invite: "You have been invited", smtp_host: "smtp.resend.com" });
    expect(await run("check", { ref: "abc", token: "t", fetchImpl: stale.fetchImpl })).toEqual({ differ: ["invite"] });
    expect(stale.calls.map((c) => c.method)).toEqual(["GET"]);
    expect(await run("push", { ref: "abc", token: "t", fetchImpl: stale.fetchImpl })).toEqual({ updated: ["invite"] });
    const patch = stale.calls.at(-1)!;
    expect(patch.method).toBe("PATCH");
    expect(patch.url).toBe("https://api.supabase.com/v1/projects/abc/config/auth");
    expect(patch.body).toEqual(authConfig());

    const same = fake({ ...authConfig(), smtp_host: "smtp.resend.com" });
    expect(await run("push", { ref: "abc", token: "t", fetchImpl: same.fetchImpl })).toEqual({ updated: [] });
    expect(same.calls.map((c) => c.method)).toEqual(["GET"]);
  });

  it("finds every template on a project that still has Supabase's defaults", () => {
    expect(differences(authConfig(), {})).toEqual(["confirmation", "email_change", "invite", "magic_link", "reauthentication", "recovery"]);
  });
});
