// Supabase Edge Function: send due patient reminders (backlog task 18). Called every few minutes by the scheduled
// workflow with the project's service key; anyone else is refused by the database (claim_due_reminders is service-only).
// Never logs a number, a name or a text.
import { createClient } from "npm:@supabase/supabase-js@2";
import { MessagingNotConfigured, providerFromEnv } from "../_shared/messaging/index.ts";
import { handleReminders, parseTemplates } from "./handler.ts";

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

const reply = (status: number, body: Record<string, unknown>) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json" } });

Deno.serve(async (req) => {
  if (req.method !== "POST") return reply(405, { error: "METHOD_NOT_ALLOWED" });
  const url = env("SUPABASE_URL", "SUPABASE_URL");
  const authorization = req.headers.get("Authorization") ?? "";
  // The caller's own keys: the database decides whether they may claim reminders.
  const caller = createClient(url, req.headers.get("apikey") ?? env("SUPABASE_ANON_KEY", "SUPABASE_PUBLISHABLE_KEYS"), {
    global: { headers: { Authorization: authorization } },
    auth: { persistSession: false, autoRefreshToken: false },
  });
  const admin = createClient(url, env("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEYS"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  try {
    const result = await handleReminders({
      async callerRpc(name, params) {
        const { data, error } = await caller.rpc(name, params);
        return { data, error: error ? { message: error.message } : null };
      },
      async adminRpc(name, params) {
        const { data, error } = await admin.rpc(name, params);
        return { data, error: error ? { message: error.message } : null };
      },
      provider: () => providerFromEnv((name) => Deno.env.get(name)),
      templates: parseTemplates(Deno.env.get("TWILIO_CONTENT_SIDS")),
      allowFake: Deno.env.get("ALLOW_FAKE_REMINDERS") === "true",
    });
    return reply(result.status, result.body);
  } catch (error) {
    if (error instanceof MessagingNotConfigured) return reply(503, { error: "MESSAGING_NOT_CONFIGURED" });
    console.error("send-reminders: unexpected failure");
    await admin.rpc("report_server_error", {
      p_source: "send-reminders", p_error_name: error instanceof Error ? error.name : "Error",
    }).then(() => undefined, () => undefined);
    return reply(500, { error: "INTERNAL" });
  }
});
