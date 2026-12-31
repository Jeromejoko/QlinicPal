/**
 * Who has a Home so far (docs/feature-specs/09.15-home.md): the people with one role. Someone with several keeps starting on the
 * first page of their menu until pull request 3. Kept apart from setups.ts because the menu needs it on the first visit.
 */
const HOME_ROLES = ["owner", "clinic_admin", "receptionist", "cashier", "nurse", "doctor", "lab_technician", "pharmacist",
  "inventory_officer", "discount_approver", "refund_approver", "lab_payments", "lab_prices", "register_import"] as const;
export type HomeRole = (typeof HOME_ROLES)[number];

export function homeRole(roleKeys: readonly string[] | undefined): HomeRole | null {
  if (roleKeys?.length !== 1) return null;
  return HOME_ROLES.find((r) => r === roleKeys[0]) ?? null;
}
