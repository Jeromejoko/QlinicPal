import { useState } from "react";
import { Navigate, useNavigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { AuthLayout } from "@/features/auth/AuthLayout";
import { roleLabel } from "@/features/staff/roleLabel";
import { useAuth } from "@/lib/auth-context";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { respondToInvitation } from "./api";

/** Shows each clinic that has invited the signed-in person, to accept or decline. */
export function InvitationsPage() {
  const { t } = useI18n();
  const { signOut } = useAuth();
  const { invitations, clinic, loading, reload } = useClinic();
  const navigate = useNavigate();
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<TranslationKey | null>(null);

  if (loading) return null;
  if (invitations.length === 0) return <Navigate to="/dashboard" replace />;

  async function answer(membershipId: string, clinicName: string, accept: boolean) {
    if (!accept && !window.confirm(t("invitations.confirmDecline", { clinic: clinicName }))) return;
    setBusyId(membershipId);
    setError(null);
    try {
      await respondToInvitation(membershipId, accept);
      reload();
      if (accept) navigate("/dashboard", { replace: true });
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusyId(null);
    }
  }

  return (
    <AuthLayout title={t("invitations.title")} intro={t("invitations.intro")}>
      <div className="flex flex-col gap-4">
        {error && <Alert>{t(error)}</Alert>}
        {invitations.map((invitation) => (
          <section key={invitation.membershipId} aria-label={invitation.clinicName}
            className="flex flex-col gap-3 rounded-lg border border-line p-4">
            <div className="text-[17px] font-semibold">{invitation.clinicName}</div>
            <div className="flex flex-wrap items-center gap-1.5 text-sm text-muted">
              {t("invitations.asRoles")}
              {invitation.roleKeys.map((key) => (
                <Badge key={key}>{roleLabel(t, key)}</Badge>
              ))}
            </div>
            <div className="flex flex-wrap gap-3">
              <Button onClick={() => void answer(invitation.membershipId, invitation.clinicName, true)}
                disabled={busyId !== null}>
                {t("invitations.accept")}
              </Button>
              <Button variant="secondary" onClick={() => void answer(invitation.membershipId, invitation.clinicName, false)}
                disabled={busyId !== null}>
                {t("invitations.decline")}
              </Button>
            </div>
          </section>
        ))}
        <div className="flex flex-wrap justify-between gap-3 text-sm">
          {clinic ? (
            <Button variant="secondary" size="sm" onClick={() => navigate("/dashboard")}>{t("invitations.later")}</Button>
          ) : (
            <span />
          )}
          <Button variant="secondary" size="sm" onClick={() => void signOut()}>{t("common.signOut")}</Button>
        </div>
      </div>
    </AuthLayout>
  );
}
