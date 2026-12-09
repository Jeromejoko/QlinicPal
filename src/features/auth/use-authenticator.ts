import { useEffect, useState, type FormEvent } from "react";
import { useAuth } from "@/lib/auth-context";
import { errorMessageKey } from "@/lib/errors";
import type { TranslationKey } from "@/lib/i18n";
import { getSupabase } from "@/lib/supabase";

export type Step =
  | { kind: "loading" }
  | { kind: "setup"; factorId: string; qrCode: string; secret: string }
  | { kind: "code"; factorId: string };

/**
 * The authenticator steps: set the app up (scan a QR code) when the person has none yet, otherwise type a code.
 * Used by the sign-in gate below and by "My account" (turning the app on).
 */
export function useAuthenticator() {
  const { reloadSession } = useAuth();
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

  return { step, code, setCode, busy, error, confirm };
}
