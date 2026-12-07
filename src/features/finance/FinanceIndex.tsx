import { Navigate } from "react-router";
import { useClinic } from "@/lib/clinic-context";
import { financeHome } from "./helpers";

export function FinanceIndex() {
  const { clinic } = useClinic();
  if (!clinic) return null;
  return <Navigate to={financeHome(clinic.permissions)} replace />;
}
