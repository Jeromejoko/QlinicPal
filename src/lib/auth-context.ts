import { createContext, useContext } from "react";
import type { Session } from "@supabase/supabase-js";

export interface AuthValue {
  session: Session | null;
  loading: boolean;
  signOut: () => Promise<void>;
  /** The sign-in was confirmed with a second factor ("aal2" in the sign-in token). */
  secondFactorConfirmed: boolean;
  /** Reads the session again, after the second factor was confirmed. */
  reloadSession: () => Promise<void>;
}

export const AuthContext = createContext<AuthValue | null>(null);

export function useAuth(): AuthValue {
  const value = useContext(AuthContext);
  if (!value) throw new Error("useAuth must be used inside AuthProvider");
  return value;
}
