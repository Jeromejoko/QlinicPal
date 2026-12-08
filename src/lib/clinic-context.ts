import type { CurrencyCode } from "./money";
import { createContext, useContext } from "react";

export interface CurrentClinic {
  membershipId: string;
  organizationId: string;
  name: string;
  slug: string;
  logoPath: string | null;
  defaultLocale: "fr-CM" | "en-CM";
  /** Prices and invoices are in this currency (fixed once a price exists). */
  defaultCurrency: CurrencyCode;
  roleKeys: string[];
  /** Used only to show or hide buttons. The database checks every action again. */
  permissions: Set<string>;
  /** Holds a permission that counts only after a second sign-in factor (database flag `requires_second_factor`). */
  needsSecondFactor: boolean;
}

/** A clinic that has invited the signed-in person and is waiting for their answer. */
export interface PendingInvitation {
  membershipId: string;
  clinicName: string;
  roleKeys: string[];
}

export interface ClinicValue {
  clinic: CurrentClinic | null;
  invitations: PendingInvitation[];
  /** True when the person's only clinic has suspended them. */
  suspended: boolean;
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
