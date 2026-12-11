import { useEffect, useState, type FormEvent } from "react";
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
import { SIGNED_OUT_IDLE_KEY } from "./IdleSignOut";

export function SignInPage() {
  const { t } = useI18n();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  // 01.05: say once why the person is back on this page.
  const [idle] = useState(() => sessionStorage.getItem(SIGNED_OUT_IDLE_KEY) === "1");
  useEffect(() => sessionStorage.removeItem(SIGNED_OUT_IDLE_KEY), []);

  async function submit(event: FormEvent) {
    event.preventDefault();
    setBusy(true);
    setError(null);
    const { error: signInError } = await getSupabase().auth.signInWithPassword({ email: email.trim(), password });
    setBusy(false);
    if (signInError) setError(errorMessageKey(signInError));
    // On success the session changes and the app moves on by itself.
  }

  return (
    <AuthLayout title={t("auth.signInTitle")} intro={t("auth.signInIntro")}>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        {idle && !error && <Alert tone="info">{t("idle.signedOut")}</Alert>}
        {error && <Alert>{t(error)}</Alert>}
        <TextField label={t("auth.email")} type="email" autoComplete="email" required value={email} placeholder={t("auth.emailPlaceholder")}
          onChange={(e) => setEmail(e.target.value)} />
        <PasswordField label={t("auth.password")} autoComplete="current-password" required placeholder={t("auth.passwordPlaceholder")}
          value={password} onChange={(e) => setPassword(e.target.value)} />
        <Link to="/forgot-password" className="inline-flex min-h-11 items-center -mt-2 self-end text-sm font-semibold text-brand hover:text-brand-hover">
          {t("auth.forgotLink")}
        </Link>
        <Button type="submit" disabled={busy || !email || !password}>
          {busy ? t("common.loading") : t("auth.signIn")}
        </Button>
        <p className="text-center text-sm text-muted">
          {t("auth.noAccount")}{" "}
          <Link to="/sign-up" className="font-semibold text-brand hover:text-brand-hover">
            {t("auth.goSignUp")}
          </Link>
        </p>
      </form>
    </AuthLayout>
  );
}
