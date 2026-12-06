import { useCallback, useEffect, useState } from "react";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { useAuth } from "@/lib/auth-context";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { loadStaff, setMemberStatus, type StaffMember } from "./api";
import { EditRolesDialog } from "./EditRolesDialog";
import { roleLabel } from "./roleLabel";

const STATUS_TONE = { active: "success", invited: "brand", suspended: "danger", removed: "neutral" } as const;

export function StaffPage() {
  const { t } = useI18n();
  const { session } = useAuth();
  const { clinic } = useClinic();
  const [members, setMembers] = useState<StaffMember[] | null>(null);
  const [siteCount, setSiteCount] = useState(0);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [editing, setEditing] = useState<StaffMember | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const organizationId = clinic?.organizationId;
  const canManage = clinic?.permissions.has("staff.manage") ?? false;
  const actorIsOwner = clinic?.roleKeys.includes("owner") ?? false;

  const refresh = useCallback(async () => {
    if (!organizationId) return;
    try {
      const result = await loadStaff(organizationId);
      setMembers(result.members);
      setSiteCount(result.siteCount);
      setError(null);
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId]);

  useEffect(() => {
    // Load once the clinic is known; refresh() only sets state after the request returns.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
  }, [refresh]);

  async function changeStatus(member: StaffMember, status: "active" | "suspended") {
    if (!organizationId) return;
    if (status === "suspended" && !window.confirm(t("staff.confirmSuspend", { name: member.fullName }))) return;
    setBusyId(member.id);
    try {
      await setMemberStatus(organizationId, member.id, status);
      await refresh();
    } catch (caught) {
      setError(errorMessageKey(caught));
    } finally {
      setBusyId(null);
    }
  }

  const active = members?.filter((m) => m.status === "active").length ?? 0;
  const suspended = members?.filter((m) => m.status === "suspended").length ?? 0;

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <h1 className="text-[26px] font-bold">{t("staff.title")}</h1>
        {canManage && (
          <div className="flex flex-col items-start gap-1 sm:items-end">
            <Button disabled title={t("staff.addSoon")}>
              {t("staff.add")}
            </Button>
            <span className="text-[13px] text-muted">{t("staff.addSoon")}</span>
          </div>
        )}
      </div>

      {error && <Alert>{t(error)}</Alert>}

      <section className="grid grid-cols-3 gap-3 sm:gap-4">
        <Stat label={t("staff.activeCount")} value={members ? active : "–"} />
        <Stat label={t("staff.suspendedCount")} value={members ? suspended : "–"} />
        <Stat label={t("staff.sitesCount")} value={members ? siteCount : "–"} />
      </section>

      <Card className="overflow-x-auto">
        <table className="w-full min-w-[720px] border-collapse text-sm">
          <thead>
            <tr className="text-left text-[13px] text-muted">
              <th scope="col" className="border-b border-line px-5 py-3.5 font-semibold">{t("staff.colName")}</th>
              <th scope="col" className="border-b border-line px-5 py-3.5 font-semibold">{t("staff.colRoles")}</th>
              <th scope="col" className="border-b border-line px-5 py-3.5 font-semibold">{t("staff.colStatus")}</th>
              <th scope="col" className="border-b border-line px-5 py-3.5 text-right font-semibold">{t("staff.colActions")}</th>
            </tr>
          </thead>
          <tbody>
            {!members && (
              <tr>
                <td colSpan={4} className="px-5 py-6 text-muted">{t("common.loading")}</td>
              </tr>
            )}
            {members?.map((member) => {
              const isSelf = member.userId === session?.user.id;
              return (
                <tr key={member.id}>
                  <td className="border-b border-line-soft px-5 py-3.5">
                    <div className="font-semibold text-[15px]">
                      {member.fullName} {isSelf && <span className="font-normal text-muted">{t("staff.you")}</span>}
                    </div>
                    {member.jobTitle && <div className="text-[13px] text-muted">{member.jobTitle}</div>}
                  </td>
                  <td className="border-b border-line-soft px-5 py-3.5">
                    <div className="flex flex-wrap gap-1.5">
                      {member.roleKeys.map((key) => (
                        <Badge key={key}>{roleLabel(t, key)}</Badge>
                      ))}
                    </div>
                  </td>
                  <td className="border-b border-line-soft px-5 py-3.5">
                    <Badge tone={STATUS_TONE[member.status]}>{t(`staff.status.${member.status}`)}</Badge>
                  </td>
                  <td className="border-b border-line-soft px-5 py-3.5">
                    {canManage && (!isSelf || actorIsOwner) && (
                      <div className="flex flex-wrap justify-end gap-2">
                        <Button variant="secondary" size="sm" onClick={() => setEditing(member)} disabled={busyId === member.id}>
                          {t("staff.editRoles")}
                        </Button>
                        {!isSelf && member.status === "active" && (
                          <Button variant="danger" size="sm" onClick={() => void changeStatus(member, "suspended")} disabled={busyId === member.id}>
                            {t("staff.suspend")}
                          </Button>
                        )}
                        {!isSelf && member.status === "suspended" && (
                          <Button variant="secondary" size="sm" onClick={() => void changeStatus(member, "active")} disabled={busyId === member.id}>
                            {t("staff.reactivate")}
                          </Button>
                        )}
                      </div>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </Card>

      {editing && organizationId && (
        <EditRolesDialog
          organizationId={organizationId}
          member={editing}
          actorIsOwner={actorIsOwner}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void refresh();
          }}
        />
      )}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: number | string }) {
  return (
    <Card className="px-3 py-3 sm:px-5 sm:py-4">
      <div className="text-[13px] text-muted">{label}</div>
      <div className="mt-1 text-2xl font-bold sm:text-[28px]">{value}</div>
    </Card>
  );
}
