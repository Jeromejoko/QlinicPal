import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/Field";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { getSupabase } from "@/lib/supabase";
import { AuthLayout } from "./AuthLayout";

export function SignInPage() {
  const { t } = useI18n();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);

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
    <AuthLayout title={t("auth.signInTitle")}>
      <form onSubmit={submit} className="flex flex-col gap-4" noValidate>
        {error && <Alert>{t(error)}</Alert>}
        <TextField label={t("auth.email")} type="email" autoComplete="email" required value={email}
          onChange={(e) => setEmail(e.target.value)} />
        <TextField label={t("auth.password")} type="password" autoComplete="current-password" required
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
