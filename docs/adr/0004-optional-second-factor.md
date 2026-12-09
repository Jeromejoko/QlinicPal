# 0004 — The authenticator app is optional, unless the clinic requires it

- **Status:** proposed (for owner review in the onboarding-feedback pull request)
- **Context:** 01.05 made a code from an authenticator app compulsory for everyone holding a sensitive permission
  (owner, clinic administrator, discount and refund approvers), following docs/02 §7 ("MFA for privileged users").
  In testing, the product owner found that it makes onboarding too long: a new owner has to install an app and scan a
  code before seeing anything. Many staff in the pilot share or change phones, which also makes a compulsory app a
  source of lock-outs (TD-173: no recovery codes yet).
- **Decision:**
  - The app is **optional**. Anyone can turn it on in **My account**; from then on every sign-in asks for the code,
    and the database refuses that person's sensitive permissions in a session without it (so a stolen password alone
    is not enough for someone who opted in).
  - A clinic can **require** it: **Settings → Sign-in security → Require the authenticator app for sensitive roles**
    (`organizations.require_second_factor`, off by default, changed only with `clinic.settings.manage`, audited).
    Then the rule of 01.05 applies unchanged: sensitive permissions count only after the code, and those people set
    the app up at their next sign-in.
  - Still enforced in the database (`app.has_permission`, `app.has_role`, `app.second_factor_needed`), never in the
    screens alone. The list of sensitive permissions does not change.
- **Consequences:** a deviation from docs/02 §7 for clinics that do not switch the requirement on: a stolen owner
  password gives the owner's full access (staff, money approvals, exports) until it is changed. Mitigations: sign-out
  after 15 minutes without activity (unchanged), the audit log, and the pilot-launch checklist, which asks the owner to
  decide whether to require the app before go-live (`docs/runbooks/pilot-launch.md`). Revisit when recovery codes exist
  (TD-173), and before onboarding a second clinic.
