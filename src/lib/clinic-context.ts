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
  /** ISO 3166 country; local phone numbers get its calling code (src/lib/phone.ts). */
  countryCode: string;
  roleKeys: string[];
  /** Which role leads on Home, when one was chosen in Staff: an order, never a permission. */
  mainRole: string | null;
  /** Used only to show or hide buttons. The database checks every action again. */
  permissions: Set<string>;
  /** The clinic requires the authenticator app for sensitive permissions (Settings, ADR 0004). */
  requireSecondFactor: boolean;
  /**
   * The clinic requires the app and this person holds a sensitive permission (database flag `requires_second_factor`):
   * the app opens only after a code.
   */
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
