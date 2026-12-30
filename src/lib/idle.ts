/** 01.05: sign-out after inactivity. The time of the last activity is shared by all tabs through local storage. */
export const IDLE_LIMIT_MS = 15 * 60 * 1000;
const LAST_ACTIVITY_KEY = "qlinicpal.lastActivity";
/** Read once by the sign-in page to say why the person was signed out. */
export const SIGNED_OUT_IDLE_KEY = "qlinicpal.signedOutIdle";

/** Milliseconds left before the sign-out; 0 or less when it is due, or when no activity was ever noted. */
export const idleTimeLeft = () => IDLE_LIMIT_MS - (Date.now() - Number(localStorage.getItem(LAST_ACTIVITY_KEY) ?? 0));
export const noteActivity = () => localStorage.setItem(LAST_ACTIVITY_KEY, String(Date.now()));

/**
 * TD-337: a browser reopened more than 15 minutes after the last activity asks for the password. Called before the
 * Supabase client exists, so a saved session that is too old is never loaded, while an email link (password reset,
 * confirmation) that brings its own new session still works.
 */
export function forgetIdleSession() {
  if (idleTimeLeft() > 0) return;
  // Supabase keeps the session under `sb-<project>-auth-token`.
  const saved = Object.keys(localStorage).filter((key) => key.startsWith("sb-") && key.endsWith("-auth-token"));
  if (saved.length === 0) return;
  for (const key of saved) localStorage.removeItem(key);
  sessionStorage.setItem(SIGNED_OUT_IDLE_KEY, "1");
}
