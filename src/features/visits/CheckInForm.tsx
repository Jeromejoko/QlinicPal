import { useEffect, useState, type FormEvent } from "react";
import { Alert } from "@/components/ui/Alert";
import { Button } from "@/components/ui/Button";
import { SelectField } from "@/components/ui/Field";
import { errorMessageKey } from "@/lib/errors";
import { useI18n, useI18nArea } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { useClinic } from "@/lib/clinic-context";
import {
  listSiteClinicians, listSiteDepartments, loadSites, VISIT_TYPES,
  type Clinician, type Site, type Visit, type VisitType, type WaitingFor,
} from "./api";
import { rememberedSite, rememberSite } from "./site";
import { useCheckIn } from "./use-check-in";

/** 03.05 / 03.06: check a patient in, with the same payment check as Today (ADR 0019). Urgent patients are never held up by it. */
export function CheckInForm({ organizationId, patientId, name, onDone, onCancel }: {
  organizationId: string; patientId: string; name: string; onDone: (v: Visit, siteName: string) => void; onCancel: () => void;
}) {
  const { t } = useI18n();
  useI18nArea("queue"); // its error messages (03.08), downloaded in the background
  const [sites, setSites] = useState<Site[] | null>(null);
  const [facilityId, setFacilityId] = useState("");
  const [visitType, setVisitType] = useState<VisitType>("consultation");
  const [urgent, setUrgent] = useState(false);
  const [waitingFor, setWaitingFor] = useState<WaitingFor>("triage");
  const [departments, setDepartments] = useState<{ id: string; name: string }[]>([]);
  const [clinicians, setClinicians] = useState<Clinician[]>([]);
  const [departmentId, setDepartmentId] = useState("");
  const [assigned, setAssigned] = useState("");
  const [error, setError] = useState<TranslationKey | null>(null);
  const { clinic } = useClinic();
  const site = sites?.find((s) => s.id === facilityId);
  const { checkIn, busy, dialogs } = useCheckIn({
    organizationId, siteId: facilityId, timeZone: site?.timezone ?? "UTC", has: (p) => clinic?.permissions.has(p) ?? false,
    onArrived: (r) => onDone(r.visit, site?.name ?? ""), onFailed: (caught) => setError(errorMessageKey(caught)),
  });

  useEffect(() => {
    loadSites(organizationId).then((list) => {
      setSites(list);
      setFacilityId(rememberedSite(organizationId, list));
    }, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId]);

  useEffect(() => {
    if (!facilityId) return;
    Promise.all([listSiteDepartments(organizationId, facilityId), listSiteClinicians(organizationId, facilityId)])
      .then(([d, c]) => { setDepartments(d); setClinicians(c); }, (caught: unknown) => setError(errorMessageKey(caught)));
  }, [organizationId, facilityId]);

  function submit(event: FormEvent) {
    event.preventDefault();
    setError(null);
    rememberSite(organizationId, facilityId);
    checkIn({ name, visitType, urgent: urgent || visitType === "emergency", target: { patient: { patientId, visitType, waitingFor,
      departmentId: departmentId || null, assignedMembershipId: assigned || null } } });
  }

  if (!sites) return <p className="text-muted">{t("common.loading")}</p>;
  return (
    <>
    <form onSubmit={submit} className="flex flex-col gap-4">
      {error && <Alert>{t(error)}</Alert>}
      <div className="grid gap-4 sm:grid-cols-2">
        {sites.length > 1 && (
          <SelectField label={t("checkin.site")} value={facilityId}
            onChange={(e) => { setFacilityId(e.target.value); setDepartmentId(""); setAssigned(""); }}>
            {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
          </SelectField>
        )}
        <SelectField label={t("checkin.type")} value={visitType} onChange={(e) => {
          const type = e.target.value as VisitType;
          setVisitType(type);
          if (type === "emergency") setUrgent(true);
        }}>
          {VISIT_TYPES.map((v) => <option key={v} value={v}>{t(`visitType.${v}`)}</option>)}
        </SelectField>
      </div>
      <label className="flex min-h-11 items-center gap-2 text-[15px]">
        <input type="checkbox" checked={urgent || visitType === "emergency"} disabled={visitType === "emergency"}
          onChange={(e) => setUrgent(e.target.checked)} className="size-4 accent-brand" />
        <span><span className="font-semibold">{t("checkin.urgent")}</span> · {t("checkin.urgentHint")}</span>
      </label>
      <fieldset className="flex flex-col gap-1.5">
        <legend className="text-sm font-semibold">{t("checkin.sendTo")}</legend>
        <div className="flex flex-wrap gap-4 text-[15px]">
          {(["triage", "doctor"] as const).map((w) => (
            <label key={w} className="flex min-h-11 items-center gap-2">
              <input type="radio" name="waitingFor" checked={waitingFor === w} onChange={() => setWaitingFor(w)} className="accent-brand" />
              {t(`checkin.sendTo.${w}`)}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="grid gap-4 sm:grid-cols-2">
        {departments.length > 0 && (
          <SelectField label={t("checkin.department")} value={departmentId} onChange={(e) => setDepartmentId(e.target.value)}>
            <option value="">{t("checkin.none")}</option>
            {departments.map((d) => <option key={d.id} value={d.id}>{d.name}</option>)}
          </SelectField>
        )}
        {clinicians.length > 0 && (
          <SelectField label={t("checkin.clinician")} hint={t("checkin.clinicianHint")} value={assigned} onChange={(e) => setAssigned(e.target.value)}>
            <option value="">{t("checkin.anyone")}</option>
            {clinicians.map((c) => <option key={c.membershipId} value={c.membershipId}>{c.name}</option>)}
          </SelectField>
        )}
      </div>
      <div className="flex flex-wrap justify-end gap-3">
        <Button variant="secondary" onClick={onCancel}>{t("common.cancel")}</Button>
        <Button type="submit" disabled={busy || !facilityId}>{busy ? t("common.loading") : t("checkin.submit")}</Button>
      </div>
    </form>
    {dialogs}
    </>
  );
}
