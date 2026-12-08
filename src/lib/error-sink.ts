import { reportError, setErrorSink } from "./error-report";
import { getSupabase, isSupabaseConfigured } from "./supabase";

/**
 * TD-016: send cleaned reports to our own database (ADR 0003). Only a signed-in person's reports are accepted; a report
 * that cannot be sent is dropped, and a failure here never reaches the person.
 */
export function startErrorReporting(): void {
  if (!isSupabaseConfigured()) return;
  setErrorSink((report) => {
    void (async () => {
      const supabase = getSupabase();
      const { data } = await supabase.auth.getSession();
      if (!data.session) return;
      await supabase.rpc("report_client_error", {
        p_kind: report.kind, p_fingerprint: report.fingerprint, p_message: report.message, p_stack: report.stack,
        p_route: report.route, p_app_version: report.appVersion, p_browser: report.browser,
      });
    })().catch(() => undefined);
  });
  window.addEventListener("error", (event) => reportError("unhandled", event.error ?? event.message));
  window.addEventListener("unhandledrejection", (event) => reportError("unhandled", event.reason));
}
