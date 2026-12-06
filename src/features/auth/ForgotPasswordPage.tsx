import { useState, type FormEvent } from "react";
import { Link } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/Field";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { AuthLayout } from "./AuthLayout";
import { requestPasswordReset } from "./password";

const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function ForgotPasswordPage() {
  const { t } = useI18n();
  const [email, setEmail] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [sentTo, setSentTo] = useState<string | null>(null);

  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!EMAIL.test(email.trim())) return setError("staff.invite.invalidEmail");
    setBusy(true);
    setError(null);
    try {
      await requestPasswordReset(email);
      setSentTo(email.trim());
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  const backToSignIn = (
    <Link to="/sign-in" className="font-semibold text-brand hover:text-brand-hover">
      {t("auth.backToSignIn")}
    </Link>
  );

  if (sentTo) {
    return (
      <AuthLayout title={t("auth.checkEmailTitle")}>
        <p className="text-[15px]">{t("auth.resetSentBody", { email: sentTo })}</p>
        <p className="mt-6 text-sm">{backToSignIn}</p>
      </AuthLayout>
    );
  }

  return (
    <AuthLayout title={t("auth.forgotTitle")} intro={t("auth.forgotIntro")}>
      <form onSubmit={submit} noValidate className="flex flex-col gap-4">
        {error && <Alert>{t(error)}</Alert>}
        <TextField label={t("auth.email")} type="email" autoComplete="email" required value={email}
          onChange={(e) => setEmail(e.target.value)} />
        <Button type="submit" disabled={busy || !email}>
          {busy ? t("common.loading") : t("auth.sendResetLink")}
        </Button>
        <p className="text-center text-sm">{backToSignIn}</p>
      </form>
    </AuthLayout>
  );
}
