/** Who opens the appointments. No imports: the menu uses this on every screen. */
export const canSeeAppointments = (p: Set<string> | undefined) => !!p && (p.has("appointment.manage") || p.has("visit.assign"));
