import { Navigate, useLocation } from "react-router";
import { useClinic } from "@/lib/clinic-context";
import { financeHome } from "./sections";

export function FinanceIndex() {
  const { clinic } = useClinic();
  if (!clinic) return null;
  return <Navigate to={financeHome(clinic.permissions) ?? "/dashboard"} replace />;
}

/** The lab test catalogue moved to Settings (UX restructure PR 3): /lab/tests/… → /settings/lab-tests/…. */
export function LabTestsRedirect() {
  const { pathname, search } = useLocation();
  return <Navigate to={`${pathname.replace(/^\/lab\/tests/, "/settings/lab-tests")}${search}`} replace />;
}

/** The old Billing addresses (bookmarks, printed links) keep working: Billing is now Finance → Invoices & balances. */
export function BillingRedirect() {
  const { pathname, search } = useLocation();
  const to = pathname.startsWith("/billing/services")
    ? "/settings/services"
    : pathname.replace(/^\/billing/, "/finance/invoices");
  return <Navigate to={`${to}${search}`} replace />;
}
