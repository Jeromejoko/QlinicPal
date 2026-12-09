import { useState, type FormEvent } from "react";
import { Link, useNavigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/Field";
import { PasswordField } from "@/components/ui/PasswordField";
import { useAuth } from "@/lib/auth-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { AuthLayout } from "./AuthLayout";
import { linkErrorInUrl, MIN_PASSWORD_LENGTH, setPassword } from "./password";

/** Where the reset email leads. The link signs the person in; here they choose a new password. */
export function ResetPasswordPage() {
  const { t } = useI18n();
  const { session, loading } = useAuth();
  const navigate = useNavigate();
  const [linkFailed] = useState(() => linkErrorInUrl(window.location.hash));
  const [password, setPasswordValue] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [done, setDone] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);

  if (loading) return null;

  // Expired, already used, or opened without a link.
  if (!session || (linkFailed && !done)) {
    return (
      <AuthLayout title={t("auth.linkInvalidTitle")} intro={t("auth.linkInvalidBody")}>
        <Link to="/forgot-password" className="font-semibold text-brand hover:text-brand-hover">
          {t("auth.requestNewLink")}
        </Link>
      </AuthLayout>
    );
  }

  if (done) {
    return (
      <AuthLayout title={t("auth.passwordChangedTitle")} intro={t("auth.passwordChangedBody")}>
        <Button onClick={() => navigate("/", { replace: true })}>{t("auth.continue")}</Button>
      </AuthLayout>
    );
  }

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (password.length < MIN_PASSWORD_LENGTH) return setError("auth.passwordTooShort");
    if (password !== confirm) return setError("auth.passwordsDiffer");
    setBusy(true);
    setError(null);
    try {
      await setPassword(password);
      setDone(true);
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <AuthLayout title={t("auth.resetTitle")}>
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        {error && <Alert>{t(error)}</Alert>}
        <TextField label={t("auth.email")} type="email" value={session.user.email ?? ""} readOnly autoComplete="username" />
        <PasswordField label={t("welcome.password")} autoComplete="new-password" required
          hint={t("auth.passwordHint")} value={password} onChange={(e) => setPasswordValue(e.target.value)} />
        <PasswordField label={t("auth.confirmPassword")} autoComplete="new-password" required
          value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        <Button type="submit" disabled={busy || !password || !confirm}>
          {busy ? t("common.loading") : t("auth.savePassword")}
        </Button>
      </form>
    </AuthLayout>
  );
}
