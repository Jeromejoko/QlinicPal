import { createClient, type SupabaseClient } from "@supabase/supabase-js";
import { forgetIdleSession } from "./idle";
import { sessionFetch } from "./session-fetch";

/**
 * Browser client: uses only the public (anon / publishable) key. All data access is protected by
 * RLS, and changes go through server commands. Never use the service-role key in the browser.
 */
let client: SupabaseClient | undefined;

const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;

export function isSupabaseConfigured(): boolean {
  return Boolean(url && anonKey);
}

export function getSupabase(): SupabaseClient {
  if (!client) {
    if (!url || !anonKey) {
      throw new Error("Supabase is not configured: set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY");
    }
    forgetIdleSession();
    client = createClient(url, anonKey, { global: { fetch: sessionFetch(anonKey) } });
  }
  return client;
}

/** A fresh idempotency key for one user action (re-used if the same action is retried). */
export function newIdempotencyKey(): string {
  return crypto.randomUUID();
}
