# 0011 — One payment gate before the doctor and the sample; the doctor closes the consultation

- **Status:** accepted (product owner, 27 December 2026; backlog row 43); "Already covered when nothing is due" changed for
  pay later by ADR 0016; in the laboratory the gate is checked at check-in and is no longer a step (ADR 0018), nor on Today (ADR 0019)
- **Context:** payment never held the doctor (queue-arrival-controls.md) and the clinic chose to be paid before the
  doctor or after the visit; lab samples waited for payment except for urgent requests; a visit reached Done only once
  settled (ADR 0008). The product owner asked for one payment step that nothing can skip, on the queue and in the lab,
  with four outcomes, and for the doctor to close the consultation.
- **Decision:**
  - Every consultation, follow-up and lab request passes a **payment gate** before the doctor or the sample: Paid, Free,
    Billed to invoice, or Emergency, pay later, or Already covered when nothing is due. The database refuses the move
    without a decision, whatever the command.
  - **Free:** a discount approver records it at once (this changes ADR 0008, where a second person always approved);
    anyone else asks an approver as before.
  - **Emergency, pay later:** anyone who checks patients in or works the lab, with a reason. Emergency care is never
    held by software (docs/02); the reason and Finance's open bill are the control.
  - **Billed to invoice:** `invoice.bill_later`, as before.
  - The clinic setting `payment_timing` is retired: a clinic that is paid after the visit records Billed to invoice
    (patient) at the gate. Urgent no longer skips payment by itself.
  - Lab tests of a consultation billed to invoice or marked pay later pass their gate with the same payer.
  - "Done only when settled" (ADR 0008) no longer holds a consultation: it is settled at the gate, and the doctor's
    Close consultation sends it to Done. Medicine is still paid at the pharmacy before it is given.
- **Consequences:**
  - Reception records one choice per patient where some clinics recorded none before.
  - Lab tests ordered on a cash-paid consultation stop at Payment: they are new money.
  - Data from before the gate is marked `before_gate`, never given an invented outcome.
  - Pull request 4 (`20270321000001`) drops the setting's column and `update_billing_settings`, and the old board's
    commands; the helpers that read the setting behave as its default ("before the doctor") did, for every clinic.
    Finance shows each decision (who, when, why) on the visit's bill page and Pay later on the Unpaid list.
