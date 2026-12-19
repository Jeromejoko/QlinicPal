// Supabase Edge Function: the read-only FHIR R4 API (11.13). Called by another system with a staff account's token.
// Uses only the caller's token (never the service key): the database decides what they may read. Logs no patient data.
import { createClient } from "npm:@supabase/supabase-js@2";
import { handleFhir, outcome, type Deps } from "./handler.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "GET, OPTIONS",
};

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
  return new Response(JSON.stringify(body), { status, headers: { ...CORS, "Content-Type": "application/fhir+json" } });
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { headers: CORS });
  const url = env("SUPABASE_URL", "SUPABASE_URL");
  const authHeader = req.headers.get("Authorization") ?? "";
  const token = authHeader.replace(/^Bearer\s+/i, "");
  const caller = createClient(url, env("SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEYS"), {
    global: { headers: { Authorization: authHeader } },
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
  };
  try {
    const result = await handleFhir(req.method, new URL(req.url), `${url}/functions/v1/fhir`, deps);
    return reply(result.status, result.body);
  } catch {
    console.error("fhir: unexpected failure"); // no personal data in logs
    const failed = outcome(500, "exception", "INTERNAL");
    return reply(failed.status, failed.body);
  }
});
