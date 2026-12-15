import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { SelectField } from "@/components/ui/Field";
import { PersonHours } from "@/features/appointments/HoursView";
import { loadSites, type Site } from "@/features/visits/api";
import { rememberedSite, rememberSite } from "@/features/visits/site";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { loadStaff, type StaffMember } from "./api";
import { roleLabel } from "./roleLabel";

/**
 * Appointments v2: one person on the staff. For doctors and nurses, their weekly working hours, appointment length and
 * days off at each site (moved here from the Appointments "Working hours" tab; same forms and storage). Changing them
 * needs appointment.manage; the server checks it, and that the hours fall inside the site's opening hours.
 */
export function StaffPersonPage() {
  const { t } = useI18n();
  const opsText = useI18nArea("ops");
  const { memberId } = useParams();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const canManage = clinic?.permissions.has("appointment.manage") ?? false;
  const [member, setMember] = useState<StaffMember | null | undefined>(undefined);
  const [sites, setSites] = useState<Site[] | null>(null);
  const [siteId, setSiteId] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);

  useEffect(() => {
    if (!organizationId) return;
    let live = true;
    Promise.all([loadStaff(organizationId), loadSites(organizationId)]).then(([staff, list]) => {
      if (!live) return;
      setMember(staff.members.find((m) => m.id === memberId) ?? null);
      setSites(list);
      setSiteId(rememberedSite(organizationId, list));
    }, (caught: unknown) => { if (live) setError(errorMessageKey(caught)); });
    return () => { live = false; };
  }, [organizationId, memberId]);

  const site = sites?.find((s) => s.id === siteId);
  const clinician = member?.roleKeys.some((r) => r === "doctor" || r === "nurse") ?? false;
  return (
    <div className="flex max-w-3xl flex-col gap-6">
      <Link to="/staff" className="inline-flex min-h-11 items-center self-start text-sm font-semibold text-brand-hover underline">
        ← {opsText ? t("staffp.back") : t("nav.staff")}
      </Link>
      {error && <Alert>{t(error)}</Alert>}
      {member === undefined && !error && <p className="text-muted">{t("common.loading")}</p>}
      {member === null && opsText && <Alert tone="info">{t("staffp.notFound")}</Alert>}
      {member && opsText && (
        <>
          <div className="flex flex-col gap-2">
            <h1 className="text-[26px] font-bold">{member.fullName}</h1>
            {member.jobTitle && <p className="text-muted">{member.jobTitle}</p>}
            <div className="flex flex-wrap gap-1.5">
              {member.roleKeys.map((key) => <Badge key={key}>{roleLabel(t, key)}</Badge>)}
            </div>
          </div>
          {!clinician && <Alert tone="info">{t("staffp.notClinician")}</Alert>}
          {clinician && organizationId && (
            <section className="flex flex-col gap-4">
              <h2 className="text-lg font-bold">
                {site && sites && sites.length > 1 ? t("staffp.hoursAt", { site: site.name }) : t("staffp.hours")}
              </h2>
              {sites && sites.length > 1 && (
                <div className="max-w-xs">
                  <SelectField label={t("checkin.site")} value={siteId}
                    onChange={(e) => { setSiteId(e.target.value); rememberSite(organizationId, e.target.value); }}>
                    {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
                  </SelectField>
                </div>
              )}
              {!canManage && <p className="text-sm text-muted">{t("staffp.readOnly")}</p>}
              {site && (
                <PersonHours key={site.id} organizationId={organizationId} facilityId={site.id} timezone={site.timezone}
                  membershipId={member.id} canManage={canManage} />
              )}
            </section>
          )}
        </>
      )}
    </div>
  );
}
