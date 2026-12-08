# 0002 — No offline data entry for the pilot; paper downtime procedure instead

- **Status:** proposed (for owner review in the 10.06 pull request)
- **Context:** docs/02 §8 allows a small encrypted queue of draft registrations or triage entries on approved, managed
  devices only, after a device and security assessment, and says that if secure offline storage cannot be shown, paper
  downtime procedures are used instead. No device assessment has been done; the offline device policy is still an open
  question for Kintsugi (docs/01, open decisions). Patient details kept in a browser on a shared or lost phone would be
  a privacy risk, and an entry that only looks saved could mislead staff about a payment or a result.
- **Decision:**
  - The pilot has **no offline data entry**. Nothing is stored in the browser except the sign-in session, the chosen
    language and the chosen site.
  - When the connection drops, the app says so at once (a banner on every screen), keeps what was typed in an open
    form, and says plainly when an action may not have been saved. Pressing again is safe: forms resend the same
    request key and one-click actions carry the record's version, so nothing is recorded twice
    (`tests/db/retry-safety.test.ts`).
  - During an outage the clinic follows the paper downtime procedure (`docs/runbooks/downtime.md`) and enters the
    paper records once the connection is back. Emergency care never waits for the software.
- **Consequences:** no patient data at rest on devices, no sync conflicts, nothing to encrypt or purge. The cost is
  double entry after an outage, and no work in the app while offline. If outages turn out to be frequent during the
  pilot, revisit this with a device assessment and the queue described in docs/02 §8 (TD-165).
