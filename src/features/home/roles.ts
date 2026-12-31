/**
 * Who has a Home (docs/feature-specs/09.15-home.md): whoever holds one of these roles. In the usual order: with several roles the
 * first one leads, unless the person has a main role. Kept apart from setups.ts because the menu needs it on the first visit.
 */
const HOME_ROLES = ["doctor", "nurse", "receptionist", "lab_technician", "pharmacist", "cashier", "owner", "inventory_officer",
  "clinic_admin", "discount_approver", "refund_approver", "lab_payments", "lab_prices", "register_import"] as const;
export type HomeRole = (typeof HOME_ROLES)[number];

/** The person's roles, the main one first, then the usual order. It never says what they may do: that is their permissions. */
export function homeRoles(roleKeys: readonly string[] | undefined, main?: string | null): HomeRole[] {
  return HOME_ROLES.filter((r) => roleKeys?.includes(r)).sort((a, b) => Number(b === main) - Number(a === main));
}
