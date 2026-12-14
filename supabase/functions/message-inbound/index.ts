// Supabase Edge Function: delivery reports from the messaging provider (backlog task 17). Deployed without the
// Supabase sign-in check (the provider has no Supabase token): the provider's own signature is checked instead.
import { createClient } from "npm:@supabase/supabase-js@2";
import { inboundUrl, providerFromEnv } from "../_shared/messaging/index.ts";
import { EMPTY_TWIML, handleInbound } from "./handler.ts";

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

Deno.serve(async (req) => {
  if (req.method !== "POST") return new Response(null, { status: 405 });
  const admin = createClient(env("SUPABASE_URL", "SUPABASE_URL"), env("SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SECRET_KEYS"), {
    auth: { persistSession: false, autoRefreshToken: false },
  });
  try {
    const form = new URLSearchParams(await req.text());
    // The signature covers the address the provider called, which is the public one, not the one seen here.
    const url = inboundUrl((name) => Deno.env.get(name)) ?? req.url;
    const result = await handleInbound({ url, headers: req.headers, form }, {
      provider: () => providerFromEnv((name) => Deno.env.get(name)),
      async adminRpc(name, params) {
        const { data, error } = await admin.rpc(name, params);
        return { data, error: error ? { message: error.message } : null };
      },
    });
    // Twilio expects TwiML for a reply; an empty answer sends nothing back.
    return result.status === 200
      ? new Response(EMPTY_TWIML, { status: 200, headers: { "Content-Type": "text/xml" } })
      : new Response(null, { status: result.status });
  } catch (error) {
    console.error("message-inbound: unexpected failure");
    await admin.rpc("report_server_error", {
      p_source: "message-inbound", p_error_name: error instanceof Error ? error.name : "Error",
    }).then(() => undefined, () => undefined);
    return new Response(null, { status: 500 });
  }
});
