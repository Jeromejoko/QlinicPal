import { createContext, useContext } from "react";

export interface CurrentClinic {
  membershipId: string;
  organizationId: string;
  name: string;
  slug: string;
  roleKeys: string[];
  /** Used only to show or hide buttons. The database checks every action again. */
  permissions: Set<string>;
}

export interface ClinicValue {
  clinic: CurrentClinic | null;
  loading: boolean;
  error: unknown;
  reload: () => void;
}

export const ClinicContext = createContext<ClinicValue | null>(null);

export function useClinic(): ClinicValue {
  const value = useContext(ClinicContext);
  if (!value) throw new Error("useClinic must be used inside ClinicProvider");
  return value;
}
