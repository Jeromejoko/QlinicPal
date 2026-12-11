# Compliance review for Cameroon (10.11)

**This is not legal advice.** It is a working list prepared from public summaries of the law (December 2026) so that
the product owner and Cameroonian counsel can confirm or correct each point quickly (TD-032). Items marked
"to confirm" must be confirmed by counsel before real patient data goes in; the official texts prevail over this
document.

## 1. The texts that apply

| Text | What matters for QlinicPal | Certainty |
|---|---|---|
| **Law No. 2024/017 of 23 December 2024 on personal data protection** | First general data-protection law. Health data is a sensitive category: processing is forbidden unless an exception applies; summaries cite the protection of a person's health among the exceptions. Rights of the person (information, access, correction, objection). Transfers of data outside Cameroon need the prior authorisation of the Personal Data Protection Authority. The 18-month transition period ended in June 2026, so the law applies now. | Summaries agree; **official text to be read by counsel** |
| Personal Data Protection Authority (created by the 2024 law) | Gives transfer authorisations and supervises. Public summaries disagree on whether it is in place yet. | **To confirm**: whether it exists, and how to ask for an authorisation meanwhile |
| Penal Code, article 310 (professional secrecy) | Disclosing confidential information learned through one's work is an offence. Applies to all clinic staff, not only doctors. | Cited by several sources; to confirm |
| Code of medical ethics (Ordre national des médecins du Cameroun) | Medical secrecy and the patient's record. No retention period was found in public sources. | **To confirm**: retention of medical records |
| Law No. 2010/012 on cybersecurity and cybercrime | Duties of those who hold electronic data (security, keeping traffic data); offences of unauthorised access. | To confirm which duties apply to a clinic's software provider |
| OHADA Uniform Act on accounting law (2017) and SYSCOHADA | Accounting books and supporting documents (invoices, receipts, cash records) kept **10 years**, readable and reliable if kept electronically. | Good; article number to confirm |
| Tax rules (Code général des impôts) | Invoice and receipt content, numbering; whether a clinic's receipts must carry particular mentions. | **To confirm** with Kintsugi's accountant (also decision D3) |

## 2. How QlinicPal meets them today

| Requirement | In QlinicPal | Gap / action |
|---|---|---|
| Lawful basis for health data | Data is recorded only to care for the patient and bill the visit; no marketing, no sharing outside the clinic | Counsel to confirm that care is a sufficient basis, or whether written consent is needed (a "consent form" document type exists to store a signed form) |
| Informing patients | Nothing yet | **Patient information notice** at reception (who holds the data, why, how long, rights, contact): TD-170 |
| Confidentiality | Each role sees only what it needs (docs/04); cashiers do not see diagnoses; every opening of a patient record and file is logged; audit log without medical content (10.02, 10.09) | Staff confidentiality undertaking signed during training (10.12) |
| Security | Separation of clinics, permissions, immutable records, audit chain, encryption in transit, security headers, backup restore tested (`docs/security/review-2026-12.md`) | MFA and sign-out after inactivity before pilot (TD-166, TD-167) |
| Right of access and correction | Staff can correct identity details (each change is audited); clinical corrections are amendments; lab reports, prescriptions and receipts print | A doctor prints the whole record on request, with the reason recorded and a receipt box to sign (TD-171 done). Billing is printed separately (TD-179) |
| Retention | Nothing is ever deleted; financial records kept indefinitely (meets the 10-year minimum) | Medical-record retention period and what to do after it (decision D6, TD-032) |
| Data outside Cameroon | Supabase and Vercel host outside Cameroon (region chosen at project creation) | **Transfer authorisation**, or hosting in Cameroon: blocker until counsel answers (TD-032). Choose the Supabase region with counsel |
| Providers (processors) | Supabase (database, files, sign-in), Vercel (website), GitHub (code, no patient data) | Data-processing terms with Supabase and Vercel reviewed and accepted by the clinic: TD-172 |
| Record of processing | Not written | One-page register (purposes, data, recipients, retention, security, transfers), kept by the clinic: TD-170 |
| Breach response | Incident log in the downtime runbook; audit trail shows who opened what | Counsel to confirm whether and when the Authority and patients must be told. A possible breach is an S1 (`docs/runbooks/feedback-and-bugs.md`) |
| Development and testing | No real patient data in code, tests, prompts, screenshots or issues (CLAUDE.md; enforced by review) | None |

## 3. Questions for counsel (send as one list)
1. Is caring for the patient a sufficient legal basis under Law 2024/017 for recording health data, or must the clinic
   collect written consent? For minors?
2. Is the Personal Data Protection Authority in place? How does a clinic obtain the transfer authorisation for hosting
   outside Cameroon, and is there a list of countries or providers already accepted?
3. Must the clinic declare or register its processing with the Authority before starting?
4. How long must medical records be kept, and what happens after (archive, destroy, hand to the patient)?
5. What must a patient information notice contain? Is a poster at reception enough?
6. Within what delay must a request for access be answered, and in what form?
7. Must a data breach be reported to the Authority or to patients, and within what delay?
8. Does Kintsugi need a data protection officer?
9. Does the receipt or invoice need any legal mentions (tax number, statement for medical services)?
10. Appointment reminders on WhatsApp (11.03): the patient's first name, the clinic's name and the appointment date and
    time pass through Meta's servers outside Cameroon. Is the patient's recorded consent (text version kept, see
    `patient_message_consents`) enough, or is a transfer authorisation also needed? Is the consent text adequate?

## 4. Sign-off
| | Name | Date | Decision |
|---|---|---|---|
| Counsel | | | |
| Product owner | | | |
| Kintsugi (clinic) | | | |

Sources consulted (public summaries, December 2026): Pollicy, "Key features of Law 2024/017"; DataGuidance,
Cameroon; PACMap, Law 2024/017; Maathis (text of Law 2024/017); OHADA, Uniform Act on accounting law (2017).
