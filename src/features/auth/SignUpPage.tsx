import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/Field";
import { PasswordField } from "@/components/ui/PasswordField";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { getSupabase } from "@/lib/supabase";
import { AuthLayout } from "./AuthLayout";

export function SignUpPage() {
  const { t } = useI18n();
  const [fullName, setFullName] = useState("");
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirm, setConfirm] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (password.length < 8) {
      setError("auth.passwordTooShort");
      return;
    }
    if (password !== confirm) {
      setError("auth.passwordsDiffer");
      return;
    }
    setBusy(true);
    setError(null);
    const { data, error: signUpError } = await getSupabase().auth.signUp({
      email: email.trim(),
      password,
      options: {
        data: { full_name: fullName.trim() },
        emailRedirectTo: `${window.location.origin}/`,
      },
    });
    setBusy(false);
    if (signUpError) {
      setError(errorMessageKey(signUpError));
      return;
    }
    // With email confirmation on, there is no session yet: ask the person to check their email.
    if (!data.session) setSentTo(email.trim());
  }

  if (sentTo) {
    return (
      <AuthLayout title={t("auth.checkEmailTitle")}>
        <p className="text-[15px]">{t("auth.checkEmailBody", { email: sentTo })}</p>
        <Link to="/sign-in" className="mt-6 inline-block font-semibold text-brand hover:text-brand-hover">
          {t("auth.goSignIn")}
        </Link>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title={t("auth.signUpTitle")} intro={t("auth.signUpIntro")}>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        {error && <Alert>{t(error)}</Alert>}
        <TextField label={t("auth.fullName")} autoComplete="name" required value={fullName} placeholder={t("auth.fullNamePlaceholder")}
          onChange={(e) => setFullName(e.target.value)} />
        <TextField label={t("auth.email")} type="email" autoComplete="email" required value={email} placeholder={t("auth.emailPlaceholder")}
          onChange={(e) => setEmail(e.target.value)} />
        <PasswordField label={t("auth.password")} autoComplete="new-password" required minLength={8} placeholder={t("auth.newPasswordPlaceholder")}
          hint={t("auth.passwordHint")} value={password} onChange={(e) => setPassword(e.target.value)} />
        <PasswordField label={t("auth.confirmPassword")} autoComplete="new-password" required
          value={confirm} onChange={(e) => setConfirm(e.target.value)} />
        <Button type="submit" disabled={busy || !fullName.trim() || !email || !password || !confirm}>
          {busy ? t("common.loading") : t("auth.signUp")}
        </Button>
        <p className="text-center text-sm text-muted">
          {t("auth.haveAccount")}{" "}
          <Link to="/sign-in" className="font-semibold text-brand hover:text-brand-hover">
            {t("auth.goSignIn")}
          </Link>
        </p>
      </form>
    </AuthLayout>
  );
}
