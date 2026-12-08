# 0003 — Error monitoring in our own database, with a daily count by GitHub issue

- **Status:** proposed (for owner review in the TD-016 pull request)
- **Context:** TD-016 asks for error monitoring that never sends medical data. The usual choice is an outside service
  (for example Sentry). That would be one more company processing data for the clinic (data-processing terms, TD-172),
  possibly hosted outside Cameroon (Law 2024/017, `docs/compliance/cameroon-review.md`), one more account and key, and
  extra script in every page (10.07 size budget). The pilot is one clinic with a few dozen people; the volume of
  errors is small.
- **Decision:**
  - Errors are stored in the QlinicPal Supabase database (`public.app_errors`), which already holds the clinic's data
    under the same terms. Messages are cleaned in the browser and again in the database; no person, clinic or patient
    is stored (`docs/feature-specs/td-016-error-monitoring.md`).
  - A daily GitHub Actions check counts the last 24 hours and opens a GitHub issue with counts only (the repository
    is public). GitHub's email notification is the alert. The details are read in the Supabase dashboard.
- **Consequences:** no new processor, no new dependency, no extra download. The alert comes once a day, not within
  minutes; errors before sign-in are not recorded; grouping and search are basic (SQL). If the app grows to several
  clinics, revisit an outside service hosted in an approved place, with the same cleaning rules.
