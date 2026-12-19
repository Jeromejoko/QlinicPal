// 11.13: one synthetic patient record, in the shape the database builds (private.fhir_record_source). No real data.
import type { RecordSource } from "../../supabase/functions/_shared/fhir/source";

const ORG = "0b7c4f6e-2d1a-4c5e-9f3b-1a2b3c4d5e6f";
const SITE = "1c8d5a7f-3e2b-4d6f-8a4c-2b3c4d5e6f70";
const DOCTOR = "2d9e6b80-4f3c-4e70-9b5d-3c4d5e6f7081";
const NURSE = "3eaf7c91-5a4d-4f81-8c6e-4d5e6f708192";
const LABTECH = "4fb08da2-6b5e-4a92-9d7f-5e6f708192a3";
const PATIENT = "5ac19eb3-7c6f-4ba3-8e80-6f708192a3b4";
const VISIT1 = "6bd2afc4-8d70-4cb4-9f91-708192a3b4c5";
const VISIT2 = "7ce3b0d5-9e81-4dc5-a0a2-8192a3b4c5d6";
const NOTE = "8df4c1e6-af92-4ed6-b1b3-92a3b4c5d6e7";

export const IDS = { ORG, SITE, DOCTOR, NURSE, LABTECH, PATIENT, VISIT1, VISIT2, NOTE };

export function sampleRecord(): RecordSource {
  return {
    generated_at: "2026-12-18T10:00:00.000Z",
    organization: { id: ORG, name: "Clinique Fictive", country_code: "CM", currency: "XAF" },
    facilities: [{ id: SITE, name: "Site Akwa", code: "AKW", address: "Rue Fictive 1, Douala", phone: "+237600000001", timezone: "Africa/Douala" }],
    practitioners: [
      { id: DOCTOR, name: "Daniel Tchoua", job_title: "Médecin généraliste", reg_no: "ONMC-0001" },
      { id: NURSE, name: "Nadia Ekane", job_title: "Infirmière", reg_no: null },
      { id: LABTECH, name: "Luc Mbida", job_title: null, reg_no: null },
    ],
    patient: {
      id: PATIENT, patient_number: "AKW-000123", family_name: "SYNTHIA", given_names: "Alpha Marie", sex: "female",
      date_of_birth: "1990-06-01", dob_is_estimated: true, phone_primary: "+237690000001", phone_secondary: "+237690000002",
      address_text: "Quartier Fictif", city: "Douala", preferred_language: "fr", occupation: "Enseignante", status: "active",
      merged_into_id: null, registered_facility_id: SITE, updated_at: "2026-12-01T09:00:00.000Z",
      identifiers: [
        { id: "9e05d2f7-b0a3-4fe7-82c4-a3b4c5d6e7f8", type: "national_id", value: "CNI-FAKE-001" },
        { id: "af16e308-c1b4-4f08-93d5-b4c5d6e7f809", type: "other", value: "Carnet 7" },
      ],
      contacts: [{ id: "b027f419-d2c5-4019-84e6-c5d6e7f8091a", full_name: "Bruno Synthia", relationship: "Frère", phone: "+237690000003" }],
    },
    allergies: [{ id: "c1380a2a-e3d6-412a-95f7-d6e7f8091a2b", label: "Pénicilline", allergy_type: "drug", severity: "severe",
      detail: "Urticaire en 2019", recorded_at: "2026-11-02T08:00:00.000Z" }],
    encounters: [
      { id: VISIT1, patient_id: PATIENT, facility_id: SITE, facility_name: "Site Akwa", visit_type: "consultation", service: "consultation",
        priority: "normal", status: "clinically_closed", outcome: "home", ticket: "C-004", ticket_date: "2026-12-10",
        checked_in_at: "2026-12-10T07:30:00.000Z", closed_at: "2026-12-10T09:10:00.000Z", cancelled_at: null, cancel_reason: null,
        assigned_id: DOCTOR, assigned_name: "Daniel Tchoua" },
      { id: VISIT2, patient_id: PATIENT, facility_id: SITE, facility_name: "Site Akwa", visit_type: "emergency", service: null,
        priority: "urgent", status: "cancelled", outcome: null, ticket: "7", ticket_date: "2026-12-12",
        checked_in_at: "2026-12-12T07:30:00.000Z", closed_at: null, cancelled_at: "2026-12-12T07:45:00.000Z",
        cancel_reason: "checked_in_by_mistake", assigned_id: null, assigned_name: null },
    ],
    vitals: [
      { id: "d2491b3b-f4e7-423b-a608-e7f8091a2b3c", visit_id: VISIT1, recorded_at: "2026-12-10T07:45:00.000Z", performer_id: NURSE,
        temperature: 38.4, pulse: 96, respiratory_rate: 20, systolic: 128, diastolic: 82, spo2: 97, weight: 61.5, height: 164,
        glucose: 5.4, pain: 3, note: "Patiente fébrile", struck: false, struck_reason: null },
      { id: "e35a2c4c-05f8-434c-b719-f8091a2b3c4d", visit_id: VISIT1, recorded_at: "2026-12-10T07:40:00.000Z", performer_id: NURSE,
        temperature: 34.0, pulse: null, respiratory_rate: null, systolic: null, diastolic: null, spo2: null, weight: null, height: null,
        glucose: null, pain: null, note: null, struck: true, struck_reason: "Thermomètre défectueux" },
    ],
    conditions: [
      { id: "f46b3d5d-1609-445d-b82a-091a2b3c4d5e", note_id: NOTE, visit_id: VISIT1, position: 1, recorded_at: "2026-12-10T09:00:00.000Z",
        recorder_id: DOCTOR, code: "B54", label: "Paludisme", certainty: "confirmed" },
      { id: "0a7c4e6e-271a-456e-893b-1a2b3c4d5e6f", note_id: NOTE, visit_id: VISIT1, position: 2, recorded_at: "2026-12-10T09:00:00.000Z",
        recorder_id: DOCTOR, code: null, label: "Fatigue", certainty: "provisional" },
    ],
    medications: [
      { id: "1b8d5f7f-382b-467f-9a4c-2b3c4d5e6f70", note_id: NOTE, visit_id: VISIT1, position: 1, authored_at: "2026-12-10T09:00:00.000Z",
        requester_id: DOCTOR, medicine: "Artéméther-luméfantrine", strength: "20/120 mg", form: "tablet", dose: "4 comprimés",
        route: "oral", frequency: "2 fois par jour", duration_days: 3, quantity: "24", instructions: "Pendant le repas" },
      { id: "2c9e6080-493c-4780-8b5d-3c4d5e6f7081", note_id: NOTE, visit_id: VISIT1, position: 2, authored_at: "2026-12-10T09:00:00.000Z",
        requester_id: DOCTOR, medicine: "Paracétamol", strength: null, form: null, dose: "1 g", route: "other", frequency: "si fièvre",
        duration_days: null, quantity: null, instructions: null },
    ],
    requests: [
      { id: "3daf7191-5a4d-4891-9c6e-4d5e6f708192", source: "note", note_id: NOTE, visit_id: VISIT1, position: 1, category: "imaging",
        test: "Radio du thorax", test_code: null, urgent: false, note: "Toux depuis 3 semaines", status: null, requisition: null,
        authored_at: "2026-12-10T09:00:00.000Z", requester_id: DOCTOR },
      { id: "4eb082a2-6b5e-49a2-8d7f-5e6f708192a3", source: "lab_order", note_id: NOTE, visit_id: VISIT1, position: null, category: "lab",
        test: "Goutte épaisse", test_code: "GE", urgent: true, note: null, status: "validated", requisition: "LAB-2026-0042",
        authored_at: "2026-12-10T09:01:00.000Z", requester_id: DOCTOR },
      { id: "5fc193b3-7c6f-4ab3-9e80-6f708192a3b4", source: "lab_order", note_id: null, visit_id: VISIT1, position: null, category: "lab",
        test: "Glycémie", test_code: null, urgent: false, note: "À jeun", status: "requested", requisition: "LAB-2026-0042",
        authored_at: "2026-12-10T09:01:00.000Z", requester_id: null },
    ],
    lab_reports: [
      { id: "4eb082a2-6b5e-49a2-8d7f-5e6f708192a3", visit_id: VISIT1, test: "Goutte épaisse", test_code: "GE",
        validated_at: "2026-12-10T10:30:00.000Z", performer_id: LABTECH, flag: "abnormal", comment: "Trophozoïtes de P. falciparum",
        version: 2, collected_at: "2026-12-10T09:20:00.000Z", specimen_number: "S-0042",
        values: [
          { key: "result", name: "Résultat", kind: "choice", unit: null, value: "Positif", flag: "abnormal", range: null },
          { key: "density", name: "Densité parasitaire", kind: "number", unit: "/µL", value: 12000, flag: null, range: null },
          { key: "hb", name: "Hb", kind: "number", unit: "g/dL", value: 11.1, flag: "critical",
            range: { low: 11.5, high: 16.5, critical_low: 7, critical_high: null } },
          { key: "remark", name: "Remarque", kind: "text", unit: null, value: null, flag: null, range: null },
        ] },
    ],
    invoices: [
      { id: "60d2a4c4-8d70-4bc4-af91-708192a3b4c5", visit_id: VISIT1, facility_id: SITE, invoice_number: "F-2026-0101", status: "partially_paid",
        currency: "XAF", total_minor: 13500, paid_minor: 10000, discount_minor: 1500, refunded_minor: 0,
        issued_at: "2026-12-10T09:15:00.000Z", created_at: "2026-12-10T07:31:00.000Z", void_reason: null,
        lines: [
          { id: "71e3b5d5-9e81-4cd5-b0a2-8192a3b4c5d6", description: "Consultation", unit_price_minor: 5000, quantity: 1, line_total_minor: 5000 },
          { id: "82f4c6e6-af92-4de6-81b3-92a3b4c5d6e7", description: "Goutte épaisse", unit_price_minor: 5000, quantity: 2, line_total_minor: 10000 },
        ] },
    ],
  };
}
