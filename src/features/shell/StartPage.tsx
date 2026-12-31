import type { ReactNode } from "react";
import { Navigate } from "react-router";
import { useClinic } from "@/lib/clinic-context";
import { canSeeToday, homeFor } from "./menu";

/**
 * /home, where everyone lands (09.15): a role without a Home yet goes on to the first page of its menu. Decided here, before
 * the page is downloaded: a late redirect would undo the person's first click in the menu.
 */
export function HomeStart({ children }: { children: ReactNode }) {
  const { clinic } = useClinic();
  const home = homeFor(clinic?.permissions, clinic?.roleKeys);
  return clinic && home !== "/home" ? <Navigate to={home} replace /> : children;
}

/** /today: the laboratory, the pharmacy and the store have no Today and go on to their own page (ADR 0015). */
export function StartPage({ children }: { children: ReactNode }) {
  const { clinic } = useClinic();
  const home = homeFor(clinic?.permissions, clinic?.roleKeys);
  return clinic && home !== "/today" && !canSeeToday(clinic.permissions) ? <Navigate to={home} replace /> : children;
}
