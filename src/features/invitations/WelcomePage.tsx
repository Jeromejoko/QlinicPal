import { useState, type FormEvent } from "react";
import { useNavigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/Field";
import { PasswordField } from "@/components/ui/PasswordField";
import { AuthLayout } from "@/features/auth/AuthLayout";
import { MIN_PASSWORD_LENGTH, setPassword } from "@/features/auth/password";
import { useAuth } from "@/lib/auth-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";

/** Where the invitation email leads: the new staff member chooses a password, then sees the invitation. */
export function WelcomePage() {
  const { t } = useI18n();
  const { session } = useAuth();
  const navigate = useNavigate();
  const [password, setPasswordValue] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const name = (session?.user.user_metadata?.full_name as string | undefined) ?? "";

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (password.length < MIN_PASSWORD_LENGTH) return setError("auth.passwordTooShort");
    if (password !== confirm) return setError("auth.passwordsDiffer");
    setBusy(true);
    setError(null);
    try {
      await setPassword(password);
      navigate("/invitations", { replace: true });
    } catch (caught) {
      setError(errorMessageKey(caught));
      setBusy(false);
    }
  }

  return (
    <AuthLayout title={t("welcome.title", { name })} intro={t("welcome.intro")}>
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        {error && <Alert>{t(error)}</Alert>}
        <TextField label={t("auth.email")} type="email" value={session?.user.email ?? ""} readOnly autoComplete="username" />
        <PasswordField label={t("welcome.password")} autoComplete="new-password" required
          hint={t("auth.passwordHint")} value={password} onChange={(e) => setPasswordValue(e.target.value)} />
        <PasswordField label={t("auth.confirmPassword")} autoComplete="new-password" required
          value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        <Button type="submit" disabled={busy || !password || !confirm}>
          {busy ? t("common.loading") : t("welcome.submit")}
        </Button>
      </form>
    </AuthLayout>
  );
}
