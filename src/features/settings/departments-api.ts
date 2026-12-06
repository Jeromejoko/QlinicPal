import { getSupabase } from "@/lib/supabase";

/** A named item the clinic manages itself: a department (per site) or a specialty (whole clinic). */
export interface LabelItem {
  id: string;
  name: string;
  archived: boolean;
  rowVersion: number;
}

export interface Department extends LabelItem {
  facilityId: string;
}

interface Row {
  id: string;
  name: string;
  archived_at: string | null;
  row_version: number;
  facility_id?: string;
}

const toItem = (r: Row): LabelItem => ({ id: r.id, name: r.name, archived: r.archived_at !== null, rowVersion: r.row_version });
const byName = (a: LabelItem, b: LabelItem) => a.name.localeCompare(b.name, "fr", { sensitivity: "base" });

export async function loadDepartmentsAndSpecialties(organizationId: string) {
  const supabase = getSupabase();
  const [sites, departments, specialties] = await Promise.all([
    supabase.from("facilities").select("id, name").eq("organization_id", organizationId).is("archived_at", null).order("created_at"),
    supabase.from("departments").select("id, facility_id, name, archived_at, row_version").eq("organization_id", organizationId).returns<Row[]>(),
    supabase.from("specialties").select("id, name, archived_at, row_version").eq("organization_id", organizationId).returns<Row[]>(),
  ]);
  for (const result of [sites, departments, specialties]) if (result.error) throw result.error;
  return {
    sites: (sites.data ?? []) as { id: string; name: string }[],
    departments: (departments.data ?? []).map((r) => ({ ...toItem(r), facilityId: r.facility_id! })).sort(byName),
    specialties: (specialties.data ?? []).map(toItem).sort(byName),
  };
}

async function call(name: string, params: Record<string, unknown>) {
  const { error } = await getSupabase().rpc(name, params);
  if (error) throw error;
}

export const createDepartment = (organizationId: string, facilityId: string, name: string, key: string) =>
  call("create_department", { p_organization_id: organizationId, p_facility_id: facilityId, p_name: name, p_idempotency_key: key });

export const updateDepartment = (organizationId: string, item: LabelItem, name: string, archived: boolean, key: string) =>
  call("update_department", {
    p_organization_id: organizationId, p_department_id: item.id, p_row_version: item.rowVersion,
    p_name: name, p_archived: archived, p_idempotency_key: key,
  });

export const createSpecialty = (organizationId: string, name: string, key: string) =>
  call("create_specialty", { p_organization_id: organizationId, p_name: name, p_idempotency_key: key });

export const updateSpecialty = (organizationId: string, item: LabelItem, name: string, archived: boolean, key: string) =>
  call("update_specialty", {
    p_organization_id: organizationId, p_specialty_id: item.id, p_row_version: item.rowVersion,
    p_name: name, p_archived: archived, p_idempotency_key: key,
  });
