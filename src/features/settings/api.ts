import { useEffect, useState } from "react";
import { getSupabase, newIdempotencyKey } from "@/lib/supabase";
import { toServices, type ServiceSetting } from "@/features/visits/services";

export const FILES_BUCKET = "clinic-files";
export const LOGO_MAX_BYTES = 1024 * 1024;
export const LOGO_TYPES: Record<string, string> = { "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp" };

export interface ClinicProfile {
  id: string;
  name: string;
  slug: string;
  defaultLocale: "fr-CM" | "en-CM";
  defaultCurrency: string;
  logoPath: string | null;
  requireDateOfBirth: boolean;
  patientIdentifierTypes: string[];
  paymentTiming: "before_doctor" | "after_visit";
  discountThresholdPercent: number;
  discountThresholdMinor: number | null;
  /** D9: a second technician validates lab results. */
  labSecondValidation: boolean;
  queueServices: ServiceSetting[];
  /** Hours with the doctor before a queue card is flagged (03.08b-queue-moves.md). */
  queueStaleHours: number;
  /** ADR 0004: people with sensitive permissions must use the authenticator app. */
  requireSecondFactor: boolean;
  /** 11.03: which patient reminders the clinic sends, and when the evening reminder goes out ("HH:MM", clinic time). */
  messages: MessageSettings;
  /** Reception flow A: one appointment length for the whole clinic (minutes). */
  appointmentSlotMinutes: number;
  rowVersion: number;
}

export interface MessageSettings {
  confirmation: boolean;
  dayBefore: boolean;
  hourBefore: boolean;
  recall: boolean;
  eveningTime: string;
}

export interface Facility {
  id: string;
  name: string;
  code: string;
  timezone: string;
  address: string | null;
  phone: string | null;
  email: string | null;
  /** Appointments v2: one block per open weekday (Monday = 1); null when not set. */
  openingHours: { day: number; start: string; end: string }[] | null;
  rowVersion: number;
}

export async function loadSettings(organizationId: string): Promise<{ clinic: ClinicProfile; facilities: Facility[] }> {
  const supabase = getSupabase();
  const [org, facilities] = await Promise.all([
    supabase
      .from("organizations")
      .select("id, name, slug, default_locale, default_currency, logo_path, require_date_of_birth, patient_identifier_types, payment_timing, discount_threshold_percent, discount_threshold_minor, lab_second_validation, queue_services, queue_stale_hours, require_second_factor, message_confirmation, message_day_before, message_hour_before, message_recall, message_evening_time, appointment_slot_minutes, row_version")
      .eq("id", organizationId)
      .single(),
    supabase
      .from("facilities")
      .select("id, name, code, timezone, address, phone, email, opening_hours, row_version")
      .eq("organization_id", organizationId)
      .is("archived_at", null)
      .order("created_at"),
  ]);
  if (org.error) throw org.error;
  if (facilities.error) throw facilities.error;
  const o = org.data;
  return {
    clinic: {
      id: o.id, name: o.name, slug: o.slug, defaultLocale: o.default_locale, defaultCurrency: o.default_currency,
      logoPath: o.logo_path, requireDateOfBirth: o.require_date_of_birth, patientIdentifierTypes: o.patient_identifier_types,
      paymentTiming: o.payment_timing,
      discountThresholdPercent: o.discount_threshold_percent ?? 10,
      discountThresholdMinor: o.discount_threshold_minor == null ? null : Number(o.discount_threshold_minor),
      labSecondValidation: o.lab_second_validation ?? false,
      queueServices: toServices(o.queue_services),
      queueStaleHours: Number(o.queue_stale_hours ?? 2),
      requireSecondFactor: o.require_second_factor ?? false,
      messages: {
        confirmation: o.message_confirmation ?? true, dayBefore: o.message_day_before ?? true,
        hourBefore: o.message_hour_before ?? true, recall: o.message_recall ?? true,
        eveningTime: String(o.message_evening_time ?? "18:00").slice(0, 5),
      },
      appointmentSlotMinutes: o.appointment_slot_minutes ?? 30,
      rowVersion: o.row_version,
    },
    facilities: (facilities.data ?? []).map((f) => ({
      id: f.id, name: f.name, code: f.code, timezone: f.timezone, address: f.address, phone: f.phone,
      email: f.email, openingHours: f.opening_hours ?? null, rowVersion: f.row_version,
    })),
  };
}

export async function updateClinicProfile(
  clinic: ClinicProfile,
  changes: { name: string; defaultLocale: string; defaultCurrency: string },
  idempotencyKey: string,
) {
  const { error } = await getSupabase().rpc("update_clinic_profile", {
    p_organization_id: clinic.id,
    p_row_version: clinic.rowVersion,
    p_name: changes.name,
    p_default_locale: changes.defaultLocale,
    p_default_currency: changes.defaultCurrency,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
}

export async function updatePatientSettings(
  clinic: ClinicProfile,
  changes: { requireDateOfBirth: boolean; identifierTypes: string[] },
  idempotencyKey: string,
) {
  const { error } = await getSupabase().rpc("update_patient_settings", {
    p_organization_id: clinic.id,
    p_row_version: clinic.rowVersion,
    p_require_date_of_birth: changes.requireDateOfBirth,
    p_identifier_types: changes.identifierTypes,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
}

export async function updateFacility(
  organizationId: string,
  facility: Facility,
  changes: Omit<Facility, "id" | "rowVersion" | "openingHours">,
  idempotencyKey: string,
) {
  const { error } = await getSupabase().rpc("update_facility", {
    p_organization_id: organizationId,
    p_facility_id: facility.id,
    p_row_version: facility.rowVersion,
    p_name: changes.name,
    p_code: changes.code,
    p_timezone: changes.timezone,
    p_address: changes.address,
    p_phone: changes.phone,
    p_email: changes.email,
    p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
}

/** Upload a new logo, make it the clinic's logo, then delete the previous file. */
export async function replaceLogo(organizationId: string, file: File): Promise<void> {
  const extension = LOGO_TYPES[file.type];
  if (!extension || file.size > LOGO_MAX_BYTES) throw new Error("INVALID_LOGO");
  const path = `org/${organizationId}/branding/logo-${crypto.randomUUID()}.${extension}`;
  const storage = getSupabase().storage.from(FILES_BUCKET);
  const upload = await storage.upload(path, file, { contentType: file.type, upsert: false });
  if (upload.error) throw upload.error;
  await setLogo(organizationId, path);
}

export async function removeLogo(organizationId: string): Promise<void> {
  await setLogo(organizationId, null);
}

async function setLogo(organizationId: string, path: string | null) {
  const { data, error } = await getSupabase().rpc("set_clinic_logo", {
    p_organization_id: organizationId,
    p_logo_path: path,
    p_idempotency_key: newIdempotencyKey(),
  });
  if (error) {
    if (path) await getSupabase().storage.from(FILES_BUCKET).remove([path]);
    throw error;
  }
  const previous = (data as { previous_logo_path?: string | null } | null)?.previous_logo_path;
  // Best effort: an old file left behind is harmless (it is private and no longer referenced).
  if (previous && previous !== path) await getSupabase().storage.from(FILES_BUCKET).remove([previous]);
}

/** A short-lived link to the private logo file, or null. */
export function useLogoUrl(path: string | null | undefined): string | null {
  const [result, setResult] = useState<{ path: string; url: string | null } | null>(null);
  useEffect(() => {
    if (!path) return;
    let active = true;
    void getSupabase()
      .storage.from(FILES_BUCKET)
      .createSignedUrl(path, 3600)
      .then(({ data }) => {
        if (active) setResult({ path, url: data?.signedUrl ?? null });
      });
    return () => {
      active = false;
    };
  }, [path]);
  return path && result?.path === path ? result.url : null;
}

/** D9: whether a second technician must validate lab results (06.11). */
export async function updateLabSettings(organizationId: string, rowVersion: number, secondValidation: boolean, idempotencyKey: string) {
  const { error } = await getSupabase().rpc("update_lab_settings", {
    p_organization_id: organizationId, p_row_version: rowVersion, p_second_validation: secondValidation, p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
}

/** ADR 0004: whether owners, administrators and approvers must use the authenticator app. */
export async function updateSecuritySettings(organizationId: string, rowVersion: number, require: boolean, idempotencyKey: string) {
  const { error } = await getSupabase().rpc("update_security_settings", {
    p_organization_id: organizationId, p_row_version: rowVersion, p_require_second_factor: require, p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
}

/** 11.03: which reminders the clinic sends, and the evening reminder time (12:00 to 20:30, on the hour or half hour). */
export async function updateMessageSettings(organizationId: string, rowVersion: number, m: MessageSettings, idempotencyKey: string) {
  const { error } = await getSupabase().rpc("update_message_settings", {
    p_organization_id: organizationId, p_row_version: rowVersion, p_confirmation: m.confirmation, p_day_before: m.dayBefore,
    p_hour_before: m.hourBefore, p_recall: m.recall, p_evening_time: m.eveningTime, p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
}

/** The evening reminder times offered: every half hour from 12:00 to 20:30 (quiet hours start at 21:00). */
export const EVENING_TIMES = Array.from({ length: 18 }, (_, i) =>
  `${String(12 + Math.floor(i / 2)).padStart(2, "0")}:${i % 2 ? "30" : "00"}`);
