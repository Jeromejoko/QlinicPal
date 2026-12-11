import { useEffect, useState } from "react";
import { Link, Navigate } from "react-router";
import { Alert } from "@/components/ui/Alert";
import { Badge } from "@/components/ui/Badge";
import { Card } from "@/components/ui/Card";
import { SelectField } from "@/components/ui/Field";
import { patientAge, patientName } from "@/features/patients/format";
import { loadSites, type Site } from "@/features/visits/api";
import { rememberedSite, rememberSite } from "@/features/visits/site";
import { useClinic } from "@/lib/clinic-context";
import { errorMessageKey } from "@/lib/errors";
import { useI18n } from "@/lib/i18n/context";
import type { TranslationKey } from "@/lib/i18n";
import { canReadClinical, listChronicDue, type ChronicDue } from "./api";
import { programmeName, useDates } from "./chronic-format";
import { PatientsTabs } from "@/features/patients/PatientsTabs";

const WINDOWS = [0, 7, 14, 30, 60];

/** 05.15: who is overdue or due soon for their chronic follow-up, with a phone number to call them back. */
export function ChronicDuePage() {
  const { t } = useI18n();
  const d = useDates();
  const { clinic } = useClinic();
  const organizationId = clinic?.organizationId;
  const allowed = canReadClinical(clinic?.permissions);
  const [sites, setSites] = useState<Site[] | null>(null);
  const [siteId, setSiteId] = useState("");
  const [within, setWithin] = useState(14);
  const [rows, setRows] = useState<{ key: string; list: ChronicDue[] } | null>(null);
  const [error, setError] = useState<{ key: string; message: TranslationKey } | null>(null);
  const requestKey = `${siteId}:${within}`;

  useEffect(() => {
    if (!organizationId || !allowed) return;
    loadSites(organizationId).then((list) => {
      setSites(list);
      setSiteId(rememberedSite(organizationId, list));
    }, (caught: unknown) => setError({ key: "", message: errorMessageKey(caught) }));
  }, [organizationId, allowed]);

  useEffect(() => {
    if (!organizationId || !siteId) return;
    let live = true;
    listChronicDue(organizationId, siteId, within).then(
      (list) => { if (live) setRows({ key: requestKey, list }); },
      (caught: unknown) => { if (live) setError({ key: requestKey, message: errorMessageKey(caught) }); });
    return () => { live = false; };
  }, [organizationId, siteId, within, requestKey]);

  if (clinic && !allowed) return <Navigate to="/dashboard" replace />;
  const list = rows?.key === requestKey ? rows.list : null;
  const failed = error && (error.key === "" || error.key === requestKey) ? error.message : null;

  return (
    <div className="flex flex-col gap-5">
      <h1 className="text-[26px] font-bold">{t("patients.title")}</h1>
      <PatientsTabs />
      <div>
        <h2 className="text-xl font-bold">{t("chronicDue.title")}</h2>
        <p className="text-muted">{t("chronicDue.intro")}</p>
      </div>
      <div className="flex flex-wrap gap-3">
        {sites && sites.length > 1 && (
          <div className="w-56">
            <SelectField label={t("checkin.site")} value={siteId}
              onChange={(e) => { setSiteId(e.target.value); if (organizationId) rememberSite(organizationId, e.target.value); }}>
              {sites.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}
            </SelectField>
          </div>
        )}
        <div className="w-80">
          <SelectField label={t("chronicDue.window")} value={String(within)} onChange={(e) => setWithin(Number(e.target.value))}>
            {WINDOWS.map((w) => <option key={w} value={w}>{w === 0 ? t("chronicDue.overdueOnly") : t("chronicDue.within", { days: w })}</option>)}
          </SelectField>
        </div>
      </div>
      {failed && <Alert>{t(failed)}</Alert>}
      {!list && !failed && <p className="text-muted">{t("common.loading")}</p>}
      {list && list.length === 0 && <p className="rounded-lg border border-dashed border-line p-4 text-muted">{t("chronicDue.none")}</p>}
      {list && list.length > 0 && (
        <Card className="overflow-x-auto p-0">
          <table className="w-full text-left text-[15px]" data-testid="chronic-due">
            <thead className="border-b border-line text-sm text-muted">
              <tr>
                <th className="px-4 py-2 font-medium">{t("chronicDue.patient")}</th>
                <th className="px-4 py-2 font-medium">{t("chronic.programme")}</th>
                <th className="px-4 py-2 font-medium">{t("chronicDue.due")}</th>
                <th className="px-4 py-2 font-medium">{t("chronicDue.lastVisit")}</th>
                <th className="px-4 py-2 font-medium">{t("chronicDue.phone")}</th>
              </tr>
            </thead>
            <tbody>
              {list.map((r) => (
                <tr key={r.id} className="border-t border-line-soft">
                  <td className="px-4 py-2">
                    <Link to={`/patients/${r.patientId}`} className="font-semibold text-brand-hover underline">{patientName(r)}</Link>
                    <div className="text-sm text-muted">{r.patientNumber} · {patientAge(t, r)}</div>
                  </td>
                  <td className="px-4 py-2">{programmeName(t, r)}</td>
                  <td className="px-4 py-2">
                    <span className="flex flex-wrap items-center gap-2">
                      {r.nextDueOn && d.day(r.nextDueOn)}
                      {r.overdue && <Badge tone="danger">{t("chronic.overdue")}</Badge>}
                    </span>
                  </td>
                  <td className="px-4 py-2">{r.lastVisitOn ? d.day(r.lastVisitOn) : t("chronic.noVisitYet")}</td>
                  <td className="px-4 py-2">
                    {r.phonePrimary ? <a href={`tel:${r.phonePrimary}`} className="tabular-nums underline">{r.phonePrimary}</a>
                      : <span className="text-muted">{t("chronicDue.noPhone")}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </Card>
      )}
    </div>
  );
}
