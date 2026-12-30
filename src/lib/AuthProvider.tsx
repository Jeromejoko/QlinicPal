import { useEffect, useMemo, useState, type ReactNode } from "react";
import type { Session } from "@supabase/supabase-js";
import { useNavigate } from "react-router";
import { AuthContext } from "./auth-context";
import { noteActivity } from "./idle";
import { getSupabase } from "./supabase";

/** The "aal" claim of the sign-in token (only read here to choose the screen; the database checks it on every call). */
function assuranceLevel(session: Session | null): string | null {
  const payload = session?.access_token.split(".")[1];
  if (!payload) return null;
  try {
    const json = atob(payload.replace(/-/g, "+").replace(/_/g, "/"));
    return (JSON.parse(json) as { aal?: string }).aal ?? null;
  } catch {
    return null;
  }
}

/**
 * Signs the person out everywhere; when the server cannot be reached, at least on this computer (Supabase keeps the
 * session otherwise). One function for the life of the app: a renewed session must not look like a change to whoever
 * depends on it (TD-336).
 */
async function signOut() {
  const { error } = await getSupabase().auth.signOut();
  if (error) await getSupabase().auth.signOut({ scope: "local" });
}

export function AuthProvider({ children }: { children: ReactNode }) {
  const [session, setSession] = useState<Session | null>(null);
  const [loading, setLoading] = useState(true);
  const navigate = useNavigate();

  useEffect(() => {
    const supabase = getSupabase();
    let active = true;
    supabase.auth.getSession().then(({ data }) => {
      if (!active) return;
      setSession(data.session);
      setLoading(false);
    });
    const { data } = supabase.auth.onAuthStateChange((event, next) => {
      setSession(next);
      setLoading(false);
      // A reset link always leads to the new-password form, even if it landed on another page.
      if (event === "PASSWORD_RECOVERY") noteActivity(); // reloading that form must not lose the link
      if (event === "PASSWORD_RECOVERY" && window.location.pathname !== "/reset-password") {
        navigate("/reset-password", { replace: true });
      }
    });
    return () => {
      active = false;
      data.subscription.unsubscribe();
    };
  }, [navigate]);

  const value = useMemo(
    () => ({
      session,
      loading,
      signOut,
      secondFactorConfirmed: assuranceLevel(session) === "aal2",
      secondFactorEnrolled: session?.user.factors?.some((f) => f.status === "verified") ?? false,
      reloadSession: async () => {
        const { data } = await getSupabase().auth.getSession();
        setSession(data.session);
      },
    }),
    [session, loading],
  );

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>;
}
