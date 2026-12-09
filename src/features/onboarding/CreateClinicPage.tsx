import { useRef, useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/Field";
import { AuthLayout } from "@/features/auth/AuthLayout";
import { useAuth } from "@/lib/auth-context";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { clinicSlug, siteCode } from "@/lib/slug";
import { getSupabase, newIdempotencyKey } from "@/lib/supabase";

/**
 * 01.02: only the clinic's name is asked. Everything else is made from it and can be changed later in Settings:
 * the first site (same name, code from the name, e.g. "ESP"), the web name (e.g. "clinique-espoir", with a number
 * added if taken), and the language of the starter lists (the screen language).
 */
export function CreateClinicPage() {
  const { t, locale } = useI18n();
  const { signOut } = useAuth();
  const { reload } = useClinic();
  const navigate = useNavigate();

  const [name, setName] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [touched, setTouched] = useState(false);
  // The same request retried (e.g. after a network error) re-uses its key, so it can never create two clinics.
  const lastAttempt = useRef<{ payload: string; key: string } | null>(null);

  const nameError = touched && name.trim().length < 2 ? t("error.REQUIRED") : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    const clinicName = name.trim();
    if (clinicName.length < 2) return;
    setBusy(true);
    setError(null);
    // A web name already used by another clinic gets a number added, without asking.
    for (let attempt = 0; attempt < 4; attempt += 1) {
      const params = {
        p_name: clinicName,
        p_slug: clinicSlug(clinicName, attempt),
        p_facility_name: clinicName.slice(0, 200),
        p_facility_code: siteCode(clinicName),
        p_locale: locale === "en" ? "en-CM" : "fr-CM",
        p_timezone: "Africa/Douala",
      };
      const payload = JSON.stringify(params);
      if (lastAttempt.current?.payload !== payload) lastAttempt.current = { payload, key: newIdempotencyKey() };
      const { error: rpcError } = await getSupabase().rpc("create_organization", {
        ...params,
        p_idempotency_key: lastAttempt.current.key,
      });
      if (!rpcError) {
        reload();
        navigate("/staff", { replace: true });
        return;
      }
      const key = errorMessageKey(rpcError);
      if (key !== "error.SLUG_TAKEN") {
        setError(key);
        setBusy(false);
        return;
      }
    }
    setError("error.SLUG_TAKEN");
    setBusy(false);
  }

  return (
    <AuthLayout title={t("onboarding.title")} intro={t("onboarding.intro")}>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        {error && <Alert>{t(error)}</Alert>}
        <TextField label={t("onboarding.clinicName")} required value={name} error={nameError} autoComplete="organization"
          hint={t("onboarding.clinicNameHint")} onChange={(e) => setName(e.target.value)} autoFocus />
        <Button type="submit" disabled={busy}>
          {busy ? t("common.loading") : t("onboarding.submit")}
        </Button>
        <Button variant="secondary" onClick={() => void signOut()}>
          {t("common.signOut")}
        </Button>
      </form>
    </AuthLayout>
  );
}
