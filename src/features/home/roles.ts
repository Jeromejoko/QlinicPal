/**
 * Who has a Home so far (docs/feature-specs/09.15-home.md): the people whose only role is in this list. Everyone else keeps
 * starting on the first page of their menu. Kept apart from setups.ts because the menu needs it on the first visit.
 */
const HOME_ROLES = ["receptionist"] as const;
export type HomeRole = (typeof HOME_ROLES)[number];

export function homeRole(roleKeys: readonly string[] | undefined): HomeRole | null {
  if (roleKeys?.length !== 1) return null;
  return HOME_ROLES.find((r) => r === roleKeys[0]) ?? null;
}
