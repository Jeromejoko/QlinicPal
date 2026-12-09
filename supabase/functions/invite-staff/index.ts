// Supabase Edge Function: invite a staff member by email (feature 01.07).
// The browser calls it with the signed-in person's token. It never logs emails or names.
import { createClient } from "npm:@supabase/supabase-js@2";
import { handleInvite, type Deps } from "./handler.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
};

/** Supabase provides these to every function; newer projects also provide key maps. */
function env(name: string, mapName: string): string {
  const direct = Deno.env.get(name);
  if (direct) return direct;
  const map = Deno.env.get(mapName);
  if (map) {
    const parsed = JSON.parse(map) as Record<string, string>;
    const first = parsed.default ?? Object.values(parsed)[0];
    if (first) return first;
  }
  throw new Error(`Missing ${name}`);
}

function reply(status: number, body: Record<string, unknown>): Response {
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/json" } });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  if (req.method !== "POST") return reply(405, { error: "METHOD_NOT_ALLOWED" });

  const url = env("SUPABASE_URL", "SUPABASE_URL");
  const authHeader = req.headers.get("Authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "");
  const caller = createClient(url, env("SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEYS"), {
    global: { headers: { Authorization: authHeader } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const admin = createClient(url, env("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEYS"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });

  const deps: Deps = {
    async callerUserId() {
      if (!token) return null;
      const { data, error } = await caller.auth.getUser(token);
      return error ? null : (data.user?.id ?? null);
    },
    async callerRpc(name, params) {
      const { data, error } = await caller.rpc(name, params);
      return { data, error: error ? { message: error.message } : null };
    },
    async lookupUserIdByEmail(email) {
      const { data, error } = await admin.rpc("lookup_user_id_by_email", { p_email: email });
      if (error) throw new Error("lookup failed");
      return (data as string | null) ?? null;
    },
    async clinicName(organizationId) {
      const { data, error } = await caller.from("organizations").select("name").eq("id", organizationId).maybeSingle();
      return error ? null : ((data as { name?: string } | null)?.name ?? null);
    },
    async inviteByEmail(email, metadata, redirectTo) {
      const { data, error } = await admin.auth.admin.inviteUserByEmail(email, {
        data: metadata,
        redirectTo,
      });
      if (error || !data.user) return { error: error?.message ?? "no user" };
      return { userId: data.user.id };
    },
  };

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return reply(400, { error: "INVALID_REQUEST" });
  }
  try {
    const result = await handleInvite(body, deps);
    return reply(result.status, result.body);
  } catch (error) {
    console.error("invite-staff: unexpected failure"); // no personal data in logs
    // TD-016: counted in the error log by type only; the message could hold an email.
    await admin.rpc("report_server_error", {
      p_source: "invite-staff", p_error_name: error instanceof Error ? error.name : "Error",
    }).then(() => undefined, () => undefined);
    return reply(500, { error: "INTERNAL" });
  }
});
