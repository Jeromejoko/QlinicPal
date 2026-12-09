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
import { FACILITY_CODE_PATTERN, SLUG_PATTERN, slugify, suggestFacilityCode } from "@/lib/slug";
import { getSupabase, newIdempotencyKey } from "@/lib/supabase";

export function CreateClinicPage() {
  const { t, locale } = useI18n();
  const { signOut } = useAuth();
  const { reload } = useClinic();
  const navigate = useNavigate();

  const [name, setName] = useState("");
  const [slug, setSlug] = useState("");
  const [facilityName, setFacilityName] = useState("");
  const [code, setCode] = useState("");
  // The clinic's language only chooses the language of the starter lists (expense and stock categories); everyone
  // picks their own screen language. It follows the screen language here and can be changed in Settings.
  const clinicLocale = locale === "en" ? "en-CM" : "fr-CM";
  // The web name, site name and site code are filled in from the clinic name; most people never need to change them.
  const [showDetails, setShowDetails] = useState(false);
  const [edited, setEdited] = useState({ slug: false, facilityName: false, code: false });
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [touched, setTouched] = useState(false);
  // Same request retried (e.g. after a network error) re-uses its key, so it can never create two clinics.
  const lastAttempt = useRef<{ payload: string; key: string } | null>(null);

  function changeName(value: string) {
    setName(value);
    if (!edited.slug) setSlug(slugify(value));
    if (!edited.facilityName) setFacilityName(value);
    if (!edited.code) setCode(suggestFacilityCode(value));
  }

  const slugError = touched && !SLUG_PATTERN.test(slug) ? t("error.INVALID_SLUG") : null;
  const codeError = touched && !FACILITY_CODE_PATTERN.test(code) ? t("error.INVALID_FACILITY_CODE") : null;
  const nameError = touched && name.trim().length < 2 ? t("error.REQUIRED") : null;
  const facilityError = touched && facilityName.trim().length < 2 ? t("error.REQUIRED") : null;

  async function submit(event: FormEvent) {
    event.preventDefault();
    setTouched(true);
    const detailsValid = facilityName.trim().length >= 2 && SLUG_PATTERN.test(slug) && FACILITY_CODE_PATTERN.test(code);
    if (!detailsValid) setShowDetails(true);
    if (name.trim().length < 2 || !detailsValid) return;
    const params = {
      p_name: name.trim(),
      p_slug: slug,
      p_facility_name: facilityName.trim(),
      p_facility_code: code,
      p_locale: clinicLocale,
      p_timezone: "Africa/Douala",
    };
    const payload = JSON.stringify(params);
    if (lastAttempt.current?.payload !== payload) lastAttempt.current = { payload, key: newIdempotencyKey() };

    setBusy(true);
    setError(null);
    const { error: rpcError } = await getSupabase().rpc("create_organization", {
      ...params,
      p_idempotency_key: lastAttempt.current.key,
    });
    setBusy(false);
    if (rpcError) {
      const key = errorMessageKey(rpcError);
      // A taken web name or site code is fixed in the details.
      if (key === "error.SLUG_TAKEN" || key === "error.CODE_TAKEN" || key === "error.INVALID_SLUG" || key === "error.INVALID_FACILITY_CODE") setShowDetails(true);
      setError(key);
      return;
    }
    reload();
    navigate("/staff", { replace: true });
  }

  return (
    <AuthLayout title={t("onboarding.title")} intro={t("onboarding.intro")}>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        {error && <Alert>{t(error)}</Alert>}
        <TextField label={t("onboarding.clinicName")} required value={name} error={nameError}
          onChange={(e) => changeName(e.target.value)} />
        {!showDetails && (
          <div className="flex flex-wrap items-baseline justify-between gap-2 rounded-lg bg-canvas p-3 text-sm" data-testid="clinic-details">
            <span className="text-muted">
              {t("onboarding.detailsSummary", { slug: slug || "…", site: facilityName || "…", code: code || "…" })}
            </span>
            <button type="button" className="font-semibold text-brand hover:text-brand-hover" onClick={() => setShowDetails(true)}>
              {t("onboarding.changeDetails")}
            </button>
          </div>
        )}
        {showDetails && (
          <fieldset className="flex flex-col gap-4 rounded-lg border border-line p-3">
            <legend className="px-1 text-sm font-semibold text-muted">{t("onboarding.details")}</legend>
            <TextField label={t("onboarding.slug")} required value={slug} hint={t("onboarding.slugHint")} error={slugError}
              onChange={(e) => {
                setSlug(e.target.value.toLowerCase());
                setEdited((s) => ({ ...s, slug: true }));
              }} />
            <TextField label={t("onboarding.facilityName")} required value={facilityName}
              hint={t("onboarding.facilityNameHint")} error={facilityError}
              onChange={(e) => {
                setFacilityName(e.target.value);
                setEdited((s) => ({ ...s, facilityName: true }));
              }} />
            <TextField label={t("onboarding.facilityCode")} required value={code} maxLength={6}
              hint={t("onboarding.facilityCodeHint", { example: `${code || "ESP"}-000123` })} error={codeError}
              onChange={(e) => {
                setCode(e.target.value.toUpperCase().replace(/[^A-Z0-9]/g, ""));
                setEdited((s) => ({ ...s, code: true }));
              }} />
          </fieldset>
        )}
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
