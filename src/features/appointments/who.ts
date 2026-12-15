/**
 * Appointments v2: whose calendar is shown ("all" or a membership id), shared by Day, Week and Month. Kept in the URL
 * (`who`) and in local storage per clinic, so it stays when switching views and when coming back.
 */
export const ALL = "all";
const storageKey = (organizationId: string) => `appt-who:${organizationId}`;

export function storedWho(organizationId: string): string | null {
  try {
    return window.localStorage.getItem(storageKey(organizationId));
  } catch {
    return null;
  }
}
export function storeWho(organizationId: string, who: string) {
  try {
    window.localStorage.setItem(storageKey(organizationId), who);
  } catch {
    // Private browsing: the URL still keeps the choice.
  }
}

/**
 * The choice to show: the URL's, else the remembered one, else the signed-in person's own calendar when they can be
 * booked, else everybody. A person who cannot be booked (no hours) is never chosen.
 */
export function pickWho(o: { asked: string | null; stored: string | null; bookable: string[]; mine: string | null }): string {
  const valid = (w: string | null) => w === ALL || (!!w && o.bookable.includes(w));
  if (valid(o.asked)) return o.asked!;
  if (valid(o.stored)) return o.stored!;
  return o.mine && o.bookable.includes(o.mine) ? o.mine : ALL;
}
