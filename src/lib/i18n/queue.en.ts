/**
 * Queue fixes (docs/feature-specs/03.08-queue-fixes.md): texts of the waiting-room board, waivers, pay before service
 * and receipts that are not in the "ops" area: the new error messages, Finance → Approvals (waivers), the receipt's
 * ticket and waiver lines, and the pharmacy's "bill first". A separate file per language, downloaded only with the screens
 * that use them, so the main language file stays within its size budget (10.07, TD-201). Same rules as en.ts: French
 * must exist for every key (tests/unit/i18n.test.ts).
 */
export const queueEn = {
  "pharmacy.billFirst": "Bill first",
  "pharmacy.payFirstHelp": "Priced medicine is billed first and given out once paid. Send the patient to the cashier with the bill.",
  "pharmacy.rxBillUnpaid": "Billed ({qty}): unpaid — send to cashier",
  "pharmacy.rxBillPaid": "Billed ({qty}): paid",
  "receipt.ticket": "Ticket {ticket}",
  "receipt.waived": "Waived",
  "receipt.waivedReason": "Reason: {reason}",
  "receipt.waivedBy": "Approved by {name}",
  "error.NO_SERVICE_PRICE": "No price set for this service. Ask the person who manages prices to add one (Settings → Services). Urgent patients can still be checked in.",
  "error.DOCTOR_BUSY": "This doctor already has a patient in the room. Wait until they send that patient on, or choose another doctor.",
  "error.DOCTOR_REQUIRED": "Choose the doctor who will see this patient.",
  "error.NOT_SETTLED": "The bill is not settled yet. Send the patient to the cashier first, or record a waiver.",
  "error.WAIVER_REASON_REQUIRED": "Write the reason for the waiver.",
  "error.WAIVER_APPROVER_REQUIRED": "Choose who approves the waiver.",
  "error.NOT_AN_APPROVER": "This person cannot approve waivers. Choose someone who approves discounts.",
  "error.WAIVER_PENDING": "A waiver is waiting for approval. Wait for the decision in Finance → Approvals.",
  "error.NOTHING_TO_WAIVE": "There is nothing to waive on this visit.",
  "error.NOT_WAIVABLE": "This bill cannot be waived any more (a payment was already taken).",
  "error.ALREADY_DECIDED": "Someone already decided on this request.",
  "error.NO_OPEN_REGISTER": "Open your cash register before taking cash (Finance → Cash register).",
  "error.MORE_THAN_BILLED": "You are giving out more than was billed. Bill the extra quantity first.",
  "error.ALREADY_BILLED": "This medicine was already billed and paid. Its bill cannot be changed here.",
  "error.NOT_BILLED": "Bill this medicine first, then give it out once it is paid.",
  "error.NO_LAB_ORDER": "No tests were asked for this patient. Order the tests first, or choose another stop.",
  "waivers.title": "Waivers to approve",
  "waivers.intro": "Visits the desk asked to waive. Approving keeps the bill lines with a 0 total and makes a 0 receipt marked Waived. Rejecting leaves the bill to pay.",
  "waivers.line": "Waive {amount} · {ticket}",
  "waivers.askedBy": "Asked by {name}, {date} · approver: {approver}",
  "waivers.approved": "Waiver approved: a 0 receipt marked Waived was made.",
  "waivers.rejected": "Waiver rejected: the bill is to pay.",
} as const;

export type QueueKey = keyof typeof queueEn;
