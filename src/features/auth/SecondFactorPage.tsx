import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/Field";
import { useAuth } from "@/lib/auth-context";
import { useI18n } from "@/lib/i18n/context";
import { AuthLayout } from "./AuthLayout";
import { useAuthenticator } from "./use-authenticator";

/** The QR code (when setting up) and the code box. */
export function AuthenticatorSteps({ auth }: { auth: ReturnType<typeof useAuthenticator> }) {
  const { t } = useI18n();
  const { step, code, setCode, busy, error, confirm } = auth;
  return (
    <>
      {error && <Alert>{t(error)}</Alert>}
      {step.kind === "loading" && !error && <p role="status" className="text-muted">{t("common.loading")}</p>}
      {step.kind === "setup" && (
        <>
          <p className="text-[15px] text-muted">{t("secondFactor.setupBody")}</p>
          <img src={step.qrCode} alt={t("secondFactor.qrAlt")} className="size-48 self-center rounded-lg border border-line bg-white p-2" />
          <p className="text-sm text-muted">
            {t("secondFactor.manualKey")} <span className="font-mono break-all text-ink" data-testid="totp-secret">{step.secret}</span>
          </p>
        </>
      )}
      {step.kind === "code" && <p className="text-[15px] text-muted">{t("secondFactor.codeBody")}</p>}
      {step.kind !== "loading" && (
        <form onSubmit={confirm} className="flex flex-col gap-4" noValidate>
          <TextField label={t("secondFactor.code")} inputMode="numeric" autoComplete="one-time-code" maxLength={6}
            pattern="[0-9]{6}" required value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))} autoFocus />
          <Button type="submit" disabled={busy || code.length !== 6}>{busy ? t("common.loading") : t("secondFactor.confirm")}</Button>
        </form>
      )}
    </>
  );
}

/**
 * 01.05 (ADR 0004): asked at sign-in when the person turned the authenticator app on, or when their clinic requires
 * it of people with sensitive permissions (then they set it up here the first time). The database refuses sensitive
 * actions until the code is given (supabase/migrations/20270115000001_optional_second_factor.sql).
 */
export function SecondFactorPage() {
  const { t } = useI18n();
  const { signOut } = useAuth();
  const auth = useAuthenticator();
  const { step } = auth;

  const title = step.kind === "setup" ? t("secondFactor.setupTitle") : t("secondFactor.codeTitle");
  return (
    <AuthLayout title={title}>
      <div className="flex flex-col gap-4">
        {step.kind === "setup" && <p className="text-[15px] font-semibold">{t("secondFactor.requiredByClinic")}</p>}
        <AuthenticatorSteps auth={auth} />
        <p className="text-sm text-muted">{t("secondFactor.lostPhone")}</p>
        <Button variant="secondary" onClick={() => void signOut()}>{t("common.signOut")}</Button>
      </div>
    </AuthLayout>
  );
}
