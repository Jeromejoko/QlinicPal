import type { RecordSource } from "../../../supabase/functions/_shared/fhir/source";
import { getSupabase } from "@/lib/supabase";
import type { ExportReason } from "@/features/patients/record-export-api";

/** 11.13: what export_patient_fhir returns: the mapper's input, plus the reason and who exported. */
export type FhirExport = RecordSource & { reason: ExportReason; exported_by: string };

/** One audited request: the server checks the rights and writes the audit event before it returns anything. */
export async function exportPatientFhir(organizationId: string, patientId: string, reason: ExportReason): Promise<FhirExport> {
  const { data, error } = await getSupabase().rpc("export_patient_fhir", {
    p_organization_id: organizationId, p_patient_id: patientId, p_reason: reason,
  });
  if (error) throw error;
  return data as FhirExport;
}

/** The read-only FHIR API's address for this clinic (the edge function `fhir`). */
export function fhirBaseUrl(organizationId: string): string {
  const url = (import.meta.env.VITE_SUPABASE_URL as string | undefined) ?? "";
  return `${url.replace(/\/$/, "")}/functions/v1/fhir/${organizationId}`;
}

export interface FhirApiSetting { enabled: boolean; enabledAt: string | null; enabledBy: string | null }
interface SettingJson { enabled: boolean; enabled_at: string | null; enabled_by: string | null }
const toSetting = (r: SettingJson): FhirApiSetting => ({ enabled: r.enabled, enabledAt: r.enabled_at, enabledBy: r.enabled_by });

export async function getFhirApi(organizationId: string): Promise<FhirApiSetting> {
  const { data, error } = await getSupabase().rpc("get_fhir_api", { p_organization_id: organizationId });
  if (error) throw error;
  return toSetting(data as SettingJson);
}

export async function setFhirApi(organizationId: string, enabled: boolean, idempotencyKey: string): Promise<FhirApiSetting> {
  const { data, error } = await getSupabase().rpc("set_fhir_api", {
    p_organization_id: organizationId, p_enabled: enabled, p_idempotency_key: idempotencyKey,
  });
  if (error) throw error;
  return toSetting(data as SettingJson);
}
