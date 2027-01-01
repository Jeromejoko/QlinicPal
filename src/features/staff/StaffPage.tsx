import { PageHeader } from "@/components/ui/PageHeader";
import { useCallback, useEffect, useState } from "react";
import { Link } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Button } from "@/components/ui/Button";
import { Card } from "@/components/ui/Card";
import { useAuth } from "@/lib/auth-context";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { notBookableIds } from "./bookable";
import { loadStaff, setMemberStatus, type InviteDelivery, type Specialty, type StaffMember } from "./api";
import { EditRolesDialog } from "./EditRolesDialog";
import { InviteDialog } from "./InviteDialog";
import { SettingsTabs } from "@/features/settings/SettingsTabs";
import { roleLabel } from "./roleLabel";

const STATUS_TONE = { active: "success", invited: "brand", suspended: "danger", removed: "neutral" } as const;

export function StaffPage() {
  const { t } = useI18n();
  const opsReady = useI18nArea("ops");
  const { session } = useAuth();
  const { clinic, reload } = useClinic();
  const [members, setMembers] = useState<StaffMember[] | null>(null);
  const [siteCount, setSiteCount] = useState(0);
  const [specialties, setSpecialties] = useState<Specialty[]>([]);
  const [error, setError] = useState<TranslationKey | null>(null);
  const [editing, setEditing] = useState<StaffMember | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [inviting, setInviting] = useState(false);
  const [notice, setNotice] = useState<{ name: string; email: string; delivery: InviteDelivery } | null>(null);
  // Appointments v2: doctors and nurses with no working hours anywhere cannot be booked.
  const [unbookable, setUnbookable] = useState<Set<string>>(new Set());

  const organizationId = clinic?.organizationId;
  const canManage = clinic?.permissions.has("staff.manage") ?? false;
  const actorIsOwner = clinic?.roleKeys.includes("owner") ?? false;

  const refresh = useCallback(async () => {
    if (!organizationId) return;
    try {
      const result = await loadStaff(organizationId);
      setMembers(result.members);
      setSiteCount(result.siteCount);
      setSpecialties(result.specialties);
      setError(null);
    } catch (caught) {
      setError(errorMessageKey(caught));
    }
  }, [organizationId]);

  useEffect(() => {
    if (!organizationId || !opsReady) return;
    let live = true;
    notBookableIds(organizationId).then((ids) => { if (live) setUnbookable(ids); }, () => undefined);
    return () => { live = false; };
  }, [organizationId, opsReady]);

  useEffect(() => {
    // Load once the clinic is known; refresh() only sets state after the request returns.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void refresh();
  }, [refresh]);

  async function changeStatus(member: StaffMember, status: "active" | "suspended" | "removed") {
    if (!organizationId) return;
    if (status === "suspended" && !window.confirm(t("staff.confirmSuspend", { name: member.fullName }))) return;
    if (status === "removed" && !window.confirm(t("staff.confirmCancelInvite", { name: member.fullName }))) return;
    setNotice(null);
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
      {/* UAT-38: Add on the title's line; the roles grid (backlog task 23) on the line below. */}
      <PageHeader title={t("settings.title")}
        action={canManage ? <Button onClick={() => { setNotice(null); setInviting(true); }}>{t("staff.add")}</Button> : null}>
        <SettingsTabs />
        {canManage && opsReady && (
          <Link to="/staff/roles" className="inline-flex min-h-11 items-center text-[15px] font-semibold text-brand-hover underline underline-offset-2">{t("roles.link")}</Link>
        )}
      </PageHeader>

      {error && <Alert>{t(error)}</Alert>}
      {notice && (
        <Alert tone="info">
          {t(notice.delivery === "email_sent" ? "staff.invite.sentEmail" : "staff.invite.sentExisting", {
            name: notice.name,
            email: notice.email,
          })}
        </Alert>
      )}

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
                      <Link to={`/staff/${member.id}`} className="underline-offset-2 hover:underline">{member.fullName}</Link>{" "}
                      {isSelf && <span className="font-normal text-muted">{t("staff.you")}</span>}
                    </div>
                    {unbookable.has(member.id) && opsReady && (
                      <Link to={`/staff/${member.id}`} className="mt-1 inline-flex" data-testid="not-bookable-badge">
                        <Badge tone="warning">{t("cal.notBookable")}</Badge>
                      </Link>
                    )}
                    {member.jobTitle && <div className="text-[13px] text-muted">{member.jobTitle}</div>}
                    {member.specialtyIds.length > 0 && (
                      <div className="text-[13px] text-muted">
                        {specialties.filter((s) => member.specialtyIds.includes(s.id)).map((s) => s.name).join(" · ")}
                      </div>
                    )}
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
                        {member.status === "invited" ? (
                          <Button variant="secondary" size="sm" onClick={() => void changeStatus(member, "removed")} disabled={busyId === member.id}>
                            {t("staff.cancelInvite")}
                          </Button>
                        ) : (
                          <Button variant="secondary" size="sm" onClick={() => setEditing(member)} disabled={busyId === member.id}>
                            {t("staff.editRoles")}
                          </Button>
                        )}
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

      {inviting && organizationId && (
        <InviteDialog
          organizationId={organizationId}
          actorIsOwner={actorIsOwner}
          onClose={() => setInviting(false)}
          onInvited={(result) => {
            setInviting(false);
            setNotice(result);
            void refresh();
          }}
        />
      )}

      {editing && organizationId && (
        <EditRolesDialog
          organizationId={organizationId}
          member={editing}
          actorIsOwner={actorIsOwner}
          specialties={specialties}
          onClose={() => setEditing(null)}
          onSaved={() => {
            setEditing(null);
            void refresh();
            // My own roles: the menu and Home follow at once.
            if (editing.id === clinic?.membershipId) reload();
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
