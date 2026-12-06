import { createClient, type SupabaseClient } from "@supabase/supabase-js";

/**
 * Browser client: uses only the public anon key. All data access is protected by RLS,
 * and mutations go through server commands. Never use the service-role key in the browser.
 */
let client: SupabaseClient | undefined;

export function getSupabase(): SupabaseClient {
  if (!client) {
    const url = import.meta.env.VITE_SUPABASE_URL as string | undefined;
    const anonKey = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined;
    if (!url || !anonKey) {
      throw new Error("Supabase is not configured: set VITE_SUPABASE_URL and VITE_SUPABASE_ANON_KEY");
    }
    client = createClient(url, anonKey);
  }
  return client;
}
