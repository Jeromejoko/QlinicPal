import { useEffect, useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { TextField } from "@/components/ui/Field";
import { useAuth } from "@/lib/auth-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { getSupabase } from "@/lib/supabase";
import { AuthLayout } from "./AuthLayout";

type Step =
  | { kind: "loading" }
  | { kind: "setup"; factorId: string; qrCode: string; secret: string }
  | { kind: "code"; factorId: string };

/**
 * 01.05: people who hold a sensitive permission confirm each sign-in with a code from an authenticator app (TOTP).
 * The first time, they set the app up here. The database refuses sensitive actions until this is done
 * (supabase/migrations/20270111000001_second_factor.sql); this screen only makes the step clear.
 */
export function SecondFactorPage() {
  const { t } = useI18n();
  const { signOut, reloadSession } = useAuth();
  const [step, setStep] = useState<Step>({ kind: "loading" });
  const [code, setCode] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    let active = true;
    (async () => {
      const mfa = getSupabase().auth.mfa;
      const { data: factors, error: listError } = await mfa.listFactors();
      if (listError) throw listError;
      const verified = factors.totp[0];
      if (verified) {
        if (active) setStep({ kind: "code", factorId: verified.id });
        return;
      }
      // An abandoned set-up leaves an unconfirmed factor: remove it before starting again.
      for (const old of factors.all.filter((f) => f.status !== "verified")) await mfa.unenroll({ factorId: old.id });
      const { data, error: enrollError } = await mfa.enroll({ factorType: "totp", friendlyName: "QlinicPal", issuer: "QlinicPal" });
      if (enrollError) throw enrollError;
      if (active) setStep({ kind: "setup", factorId: data.id, qrCode: data.totp.qr_code, secret: data.totp.secret });
    })().catch((caught: unknown) => {
      if (active) setError(errorMessageKey(caught));
    });
    return () => {
      active = false;
    };
  }, []);

  async function confirm(event: FormEvent) {
    event.preventDefault();
    if (step.kind === "loading") return;
    setBusy(true);
    setError(null);
    const { error: verifyError } = await getSupabase().auth.mfa.challengeAndVerify({ factorId: step.factorId, code: code.trim() });
    setBusy(false);
    if (verifyError) {
      const key = errorMessageKey(verifyError);
      setError(key === "connection.lost" ? key : "secondFactor.wrongCode");
      setCode("");
      return;
    }
    await reloadSession();
  }

  const title = step.kind === "setup" ? t("secondFactor.setupTitle") : t("secondFactor.codeTitle");
  return (
    <AuthLayout title={title}>
      <div className="flex flex-col gap-4">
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
        <p className="text-sm text-muted">{t("secondFactor.lostPhone")}</p>
        <Button variant="secondary" onClick={() => void signOut()}>{t("common.signOut")}</Button>
      </div>
    </AuthLayout>
  );
}
