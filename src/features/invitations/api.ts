import { getSupabase, newIdempotencyKey } from "@/lib/supabase";

/** The invited person accepts (they join the clinic) or declines. */
export async function respondToInvitation(membershipId: string, accept: boolean): Promise<void> {
  const { error } = await getSupabase().rpc("respond_to_invitation", {
    p_membership_id: membershipId,
    p_accept: accept,
    p_idempotency_key: newIdempotencyKey(),
  });
  if (error) throw error;
}

/** First visit from the invitation email: the person chooses their password. */
export async function setPassword(password: string): Promise<void> {
  const { error } = await getSupabase().auth.updateUser({ password });
  if (error) throw error;
}
