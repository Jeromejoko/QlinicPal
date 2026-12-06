import { getSupabase } from "@/lib/supabase";

export const MIN_PASSWORD_LENGTH = 8;

/**
 * Ask Supabase to email a reset link. Supabase answers the same way whether or not the email has an
 * account, so the page never reveals who uses QlinicPal.
 */
export async function requestPasswordReset(email: string): Promise<void> {
  const { error } = await getSupabase().auth.resetPasswordForEmail(email.trim(), {
    redirectTo: `${window.location.origin}/reset-password`,
  });
  if (error) throw error;
}

/** Set a new password for the signed-in person (after an invitation or a reset link). */
export async function setPassword(password: string): Promise<void> {
  const { error } = await getSupabase().auth.updateUser({ password });
  if (error) throw error;
}

/** Supabase puts link problems (expired, already used) in the address after "#". */
export function linkErrorInUrl(hash: string): boolean {
  const params = new URLSearchParams(hash.replace(/^#/, ""));
  return params.has("error") || params.has("error_code");
}
