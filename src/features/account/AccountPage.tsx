import { PageHeader } from "@/components/ui/PageHeader";
import { useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { DaySummarySection } from "./DaySummarySection";
import { AuthenticatorSteps } from "@/features/auth/SecondFactorPage";
import { useAuthenticator } from "@/features/auth/use-authenticator";
import { useAuth } from "@/lib/auth-context";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { getSupabase } from "@/lib/supabase";

/** "My account": who is signed in, and the optional authenticator app (ADR 0004). */
export function AccountPage() {
  const { t } = useI18n();
  const { session } = useAuth();
  const name = (session?.user.user_metadata?.full_name as string | undefined) ?? "";
  return (
    <div className="flex max-w-2xl flex-col gap-6">
      <PageHeader title={t("account.title")} />
      <section className="flex flex-col gap-1 rounded-card border-2 border-ink bg-surface p-5">
        {name && <p className="text-[17px] font-semibold">{name}</p>}
        <p className="text-muted">{session?.user.email}</p>
      </section>
      <DaySummarySection />
      <AuthenticatorSection />
    </div>
  );
}

function AuthenticatorSection() {
  const { t } = useI18n();
  const { secondFactorEnrolled, reloadSession } = useAuth();
  const { clinic } = useClinic();
  const [settingUp, setSettingUp] = useState(false);
  const [confirmingOff, setConfirmingOff] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<TranslationKey | null>(null);
  // Required by the clinic for this person's role: it cannot be turned off here.
  const required = clinic?.needsSecondFactor ?? false;

  async function turnOff() {
    setBusy(true);
    setError(null);
    try {
      const mfa = getSupabase().auth.mfa;
      const { data, error: listError } = await mfa.listFactors();
      if (listError) throw listError;
      for (const factor of data.all) {
        const { error: removeError } = await mfa.unenroll({ factorId: factor.id });
        if (removeError) throw removeError;
      }
      // A fresh token no longer says "confirmed with a code" for an app that is gone.
      await getSupabase().auth.refreshSession();
      await reloadSession();
      setConfirmingOff(false);
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="flex flex-col gap-4 rounded-card border-2 border-ink bg-surface p-5" aria-labelledby="authenticator-title">
      <div>
        <h2 id="authenticator-title" className="text-[18px] font-bold">{t("account.authenticator")}</h2>
        <p className="text-sm text-muted">{t("account.authenticatorIntro")}</p>
      </div>
      {error && <Alert>{t(error)}</Alert>}
      <p className="text-[15px] font-semibold" data-testid="authenticator-status">
        {secondFactorEnrolled ? t("account.authenticatorOn") : t("account.authenticatorOff")}
      </p>
      {!secondFactorEnrolled && !settingUp && (
        <div><Button onClick={() => setSettingUp(true)}>{t("account.turnOn")}</Button></div>
      )}
      {!secondFactorEnrolled && settingUp && <SetUp onCancel={() => setSettingUp(false)} />}
      {secondFactorEnrolled && required && <p className="text-sm text-muted">{t("account.requiredByClinic")}</p>}
      {secondFactorEnrolled && !required && !confirmingOff && (
        <div><Button variant="secondary" onClick={() => setConfirmingOff(true)}>{t("account.turnOff")}</Button></div>
      )}
      {secondFactorEnrolled && !required && confirmingOff && (
        <div className="flex flex-col gap-3 rounded-lg border border-line p-4">
          <p className="text-[15px]">{t("account.turnOffConfirm")}</p>
          <div className="flex flex-wrap gap-2">
            <Button variant="danger" disabled={busy} onClick={() => void turnOff()}>
              {busy ? t("common.loading") : t("account.turnOffNow")}
            </Button>
            <Button variant="secondary" onClick={() => setConfirmingOff(false)}>{t("common.cancel")}</Button>
          </div>
        </div>
      )}
    </section>
  );
}

/** Mounted only when the person chose to turn the app on: the set-up starts then, not on page load. */
function SetUp({ onCancel }: { onCancel: () => void }) {
  const { t } = useI18n();
  const auth = useAuthenticator();
  return (
    <div className="flex max-w-sm flex-col gap-4">
      <AuthenticatorSteps auth={auth} />
      <Button variant="secondary" onClick={onCancel}>{t("common.cancel")}</Button>
    </div>
  );
}
