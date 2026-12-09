import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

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
