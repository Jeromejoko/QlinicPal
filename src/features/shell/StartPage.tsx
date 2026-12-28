import type { ReactNode } from "react";
import { Navigate } from "react-router";
import { useClinic } from "@/lib/clinic-context";
import { homeFor } from "./menu";

/**
 * /today: the laboratory, the pharmacy and the store go on to their own page (ADR 0015). Decided here, before Today is
 * downloaded: a late redirect would undo the person's first click in the menu.
 */
export function StartPage({ children }: { children: ReactNode }) {
  const { clinic } = useClinic();
  const home = homeFor(clinic?.permissions);
  return clinic && home !== "/today" ? <Navigate to={home} replace /> : children;
}
