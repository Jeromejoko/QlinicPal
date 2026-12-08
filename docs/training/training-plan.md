# Staff training plan (10.12)

For the product owner and the Kintsugi manager. Training happens in a **separate training clinic** created in
QlinicPal (never in the pilot clinic, whose posted records cannot be removed: TD-159), with made-up patients only.

## 1. Before training
- [ ] Training clinic created, with the same services, prices, lab tests, stock items and sites as Kintsugi.
- [ ] One account per person, with the person's own role. **No shared accounts** (docs/02 §7).
- [ ] Each person can sign in from the device they will use at work (phone, tablet or computer).
- [ ] Printed: the role guide (`quick-guides.md`), the paper downtime forms (`docs/runbooks/downtime.md`).
- [ ] A projector or large screen for the demonstrations.

## 2. Sessions

| # | Who | Length | Content |
|---|---|---|---|
| 1 | Everyone | 1 h | Why QlinicPal; signing in, changing the language, signing out; the menu; **confidentiality**: what each role sees, every opening of a record is logged, never share a password, never photograph a screen with a patient on it; what to do when the connection drops (paper procedure). Everyone signs the confidentiality undertaking (section 4). |
| 2 | Reception | 1 h 30 | Their guide, then practice: register 5 patients (including one with only an estimated age, one possible duplicate), book, check in, the waiting room, urgent arrivals. |
| 3 | Nurses | 1 h | Their guide; vital signs, triage, sending to the doctor, chronic follow-up, giving stock to a patient or department. |
| 4 | Doctors | 1 h 30 | Their guide; consultation note, diagnosis, prescription, lab and referral requests, signing, amending with a reason, certificates, ending a visit, reading results and trends. |
| 5 | Laboratory | 1 h | Their guide; worklist, samples and labels, entering and validating results, rejecting a sample, reports. |
| 6 | Cashiers | 1 h 30 | Their guide; opening the register, bills, payments in cash and MoMo/Orange Money with reference, discounts and refunds that need approval, expenses, **blind count** and closing. |
| 7 | Storekeeper | 1 h | Their guide; catalogue, receiving with batch and expiry, transfers, adjustments, counts, orders, alerts. |
| 8 | Owner / manager | 2 h | Their guide; staff and roles, settings, approvals, reconciling registers, dashboards and reports, exports, the audit trail, the downtime and backup runbooks, how to report a problem (`docs/runbooks/feedback-and-bugs.md`). |
| 9 | Everyone | 2 h | **Dress rehearsal**: the full clinic day of `docs/testing/uat-scripts.md`, each person in their role, in the training clinic. Then 15 minutes of paper downtime: switch off the internet, work on paper, switch it back on, enter the paper records. |

## 3. Who is ready
A person is ready when, in the training clinic and without help, they have done their part of the dress rehearsal
and the downtime exercise. The trainer ticks them off:

| Name | Role | Session 1 | Role session | Dress rehearsal | Downtime | Undertaking signed | Ready |
|---|---|---|---|---|---|---|---|
| | | | | | | | |

Go-live needs every person on the first week's rota to be ready (`docs/runbooks/pilot-launch.md`).

## 4. Confidentiality undertaking (to print and sign) / Engagement de confidentialité (à imprimer et signer)

> Je soussigné(e) ……………………, (fonction) ……………………, m'engage à :
> - ne consulter dans QlinicPal que les dossiers nécessaires à mon travail ;
> - ne jamais révéler une information sur un patient, sauf aux personnes qui le soignent ;
> - ne jamais prêter mon mot de passe ni utiliser le compte d'un collègue ;
> - me déconnecter quand je quitte un poste partagé ;
> - ne jamais photographier ni copier un écran ou un document qui montre un patient ;
> - signaler sans délai toute perte d'appareil ou tout accès suspect.
>
> Je sais que chaque ouverture de dossier est enregistrée, et que la violation du secret professionnel est punie par
> la loi (Code pénal, art. 310).
>
> Fait à …………, le …………  Signature :

(English: the person undertakes to open only the records their work needs, never disclose patient information except
to those caring for the patient, never share a password or use a colleague's account, sign out of shared computers,
never photograph or copy a screen or document showing a patient, and report a lost device or suspicious access at
once. Every opening of a record is logged; breaching professional secrecy is an offence.)

## 5. After go-live
- First two weeks: a trainer or "super-user" per shift answers questions on the spot.
- A short refresher after one month on what people found hard (from the feedback log).
- New staff: sessions 1 and their role session, then a supervised day, before getting their own account.
