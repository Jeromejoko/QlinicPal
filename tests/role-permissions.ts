/** What each standard role may do (docs/04), for the menu tests and the browser tests of Home. */
export const ROLES = {
  owner: "appointment.manage audit.read billing.adjustment.request cash_session.close cash_session.open cash_session.reconcile "
    + "clinic.settings.manage data.export discount.apply discount.approve expense.approve expense.create finance.reports.read "
    + "invoice.bill_later invoice.create invoice.read invoice.void lab.catalog.manage lab.price.manage medicine.price.manage "
    + "patient.create patient.documents.upload patient.import_bulk patient.merge patient.message patient.read patient.update "
    + "payment.record pharmacy.dispense price.manage procurement.manage queue.manage receipt.print refund.issue "
    + "report.government.manage reports.operational.read service.catalog.manage staff.manage stock.adjust.approve stock.adjust.request "
    + "stock.items.lab stock.items.medicine stock.movement.post stock.read visit.assign visit.checkin",
  clinic_admin: "appointment.manage audit.read clinic.settings.manage expense.create invoice.bill_later invoice.read lab.catalog.manage "
    + "medicine.price.manage patient.create patient.documents.upload patient.import_bulk patient.message patient.read patient.update "
    + "price.manage queue.manage report.government.manage reports.operational.read service.catalog.manage staff.manage stock.read "
    + "visit.assign visit.checkin",
  receptionist: "appointment.manage invoice.bill_later invoice.read patient.create patient.documents.upload patient.message "
    + "patient.read patient.update queue.manage reports.operational.read visit.assign visit.checkin",
  cashier: "billing.adjustment.request cash_session.close cash_session.open discount.apply expense.create invoice.bill_later "
    + "invoice.create invoice.read patient.read payment.record receipt.print",
  nurse: "appointment.manage clinical.amend clinical.read clinical.sign clinical.write lab.result.read patient.create "
    + "patient.documents.read patient.documents.upload patient.import_review patient.read patient.update queue.manage "
    + "stock.movement.post stock.read triage.record visit.assign visit.checkin",
  doctor: "appointment.manage certificate.issue clinical.amend clinical.read clinical.sign clinical.write lab.request "
    + "lab.result.confirm_abnormal lab.result.read patient.create patient.documents.read patient.documents.upload patient.import_review "
    + "patient.merge patient.read patient.record.export patient.update prescription.create queue.manage referral.create "
    + "reports.operational.read stock.read triage.record visit.assign visit.checkin visit.close_clinical",
  lab_technician: "lab.catalog.manage lab.result.enter lab.result.read lab.result.validate lab.specimen.manage lab.walk_in "
    + "lab.worklist.read patient.read_basic reports.operational.read stock.items.lab stock.movement.post",
  pharmacist: "medicine.price.manage pharmacy.dispense stock.items.medicine stock.movement.post",
  inventory_officer: "expense.create procurement.manage reports.operational.read stock.adjust.request stock.items.lab "
    + "stock.items.medicine stock.movement.post stock.read",
};
