// Supabase Edge Function: read one register page photo with the AI reader (02.12 phase 2, ADR 0009). Called by the
// browser with the signed-in person's token. Never logs the image, the rows or the provider's text.
import Anthropic from "npm:@anthropic-ai/sdk@0";
import { createClient } from "npm:@supabase/supabase-js@2";
import { readerFromEnv, VisionNotConfigured } from "../_shared/vision/index.ts";
import { handlePageRead, type Deps } from "./handler.ts";

const CORS = {
  "Access-Control-Allow-Origin": "*",
  "Access-Control-Allow-Headers": "authorization, x-client-info, apikey, content-type",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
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
    async adminRpc(name, params) {
      const { data, error } = await admin.rpc(name, params);
      return { data, error: error ? { message: error.message } : null };
    },
    async download(path) {
      const { data, error } = await admin.storage.from("clinic-files").download(path);
      return error || !data ? null : new Uint8Array(await data.arrayBuffer());
    },
    reader: () => readerFromEnv((name) => Deno.env.get(name), (apiKey) => new Anthropic({ apiKey, maxRetries: 2 })),
  };

  let body: unknown;
  try {
    body = await req.json();
  } catch {
    return reply(400, { error: "INVALID_REQUEST" });
  }
  try {
    const result = await handlePageRead(body, deps);
    return reply(result.status, result.body);
  } catch (error) {
    if (error instanceof VisionNotConfigured) return reply(503, { error: "AI_NOT_CONFIGURED" });
    console.error("register-page-read: unexpected failure"); // no personal data in logs
    await admin.rpc("report_server_error", {
      p_source: "register-page-read", p_error_name: error instanceof Error ? error.name : "Error",
    }).then(() => undefined, () => undefined);
    return reply(500, { error: "INTERNAL" });
  }
});
