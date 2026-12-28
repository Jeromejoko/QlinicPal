import { call } from "@/features/stock/api";

/** 01.02 setup checklist: the tasks in the order they are shown, with the page where each one is done. */
export const SETUP_TASKS = [
  { key: "clinic_details", to: "/settings" },
  { key: "departments", to: "/settings/departments" },
  { key: "prices", to: "/settings/services" },
  { key: "medicine_prices", to: "/stock" },
  { key: "reagents", to: "/stock/reagents" },
  { key: "team", to: "/staff" },
  { key: "opening_hours", to: "/staff" },
  { key: "first_patient", to: "/patients/new" },
  { key: "first_visit", to: "/today" },
] as const;
export type SetupTask = (typeof SETUP_TASKS)[number]["key"];
export interface SetupProgress { dismissed: boolean; done: Record<SetupTask, boolean> }

export const loadSetupProgress = (organizationId: string) =>
  call<{ dismissed_at: string | null; tasks: Record<string, unknown> }>("setup_progress", { p_organization_id: organizationId })
    .then((r): SetupProgress => ({
      dismissed: r.dismissed_at !== null,
      done: Object.fromEntries(SETUP_TASKS.map((s) => [s.key, r.tasks?.[s.key] === true])) as Record<SetupTask, boolean>,
    }));

export const dismissSetupChecklist = (organizationId: string, idempotencyKey: string) =>
  call<{ dismissed_at: string }>("dismiss_setup_checklist", { p_organization_id: organizationId, p_idempotency_key: idempotencyKey });
